// The `Llm` actor serves an OpenAI-compatible API from its raw HTTP handler.
// Clients reach it through the Rivet gateway: <endpoint>/gateway/<actorId>/request/v1
import { availableParallelism } from "node:os";
import { Actor } from "@rivetkit/effect";
import { Data, Effect, Queue, Semaphore, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { type ChatHistoryItem, type ChatModelFunctions, LlamaChat } from "node-llama-cpp";
import { Model } from "./model.ts";
import { ChatCompletionRequest, type Completion, encoder, modelsBody, toChatHistory, toFunctions, toServerSentEvents } from "./openai.ts";

class GenerationError extends Data.TaggedError("GenerationError")<{ readonly cause: unknown }> {}
class Busy extends Data.TaggedError("Busy")<{ readonly message: string }> {}
class PromptTooLong extends Data.TaggedError("PromptTooLong")<{ readonly message: string }> {}

const busy = () => new Busy({ message: "Golem is busy. Try again in a minute." })

/** A request that has not finished this long after it arrived, waiting or running, is dropped. */
const REQUEST_DEADLINE = "5 minutes";
/** Requests waiting or running at once. More are refused, so a burst can't pile up behind the model. */
const MAX_PENDING = 10;

/**
 * Runs `work` with an abort signal. Interruption aborts it and then waits for it to settle, so
 * whoever holds a lock around it keeps the lock until node-llama-cpp has really stopped.
 */
const untilSettled = <A>(work: (signal: AbortSignal) => Promise<A>) =>
	Effect.callback<A, GenerationError>((resume) => {
		const controller = new AbortController();
		const promise = work(controller.signal);
		promise.then(
			(value) => resume(Effect.succeed(value)),
			(cause) => resume(Effect.fail(new GenerationError({ cause }))),
		);
		return Effect.promise(() => {
			controller.abort();
			return promise.then(
				() => undefined,
				() => undefined,
			);
		});
	});

export const Llm = Actor.make("Llm");

export const LlmLive = Llm.toLayer(
	Effect.gen(function* () {
		const model = yield* Model;

		// One context per awake actor, released when it sleeps. node-llama-cpp defaults to one
		// thread per math core, which is 1 on a 2-vCPU node and about 6x slower. An 8-bit KV cache
		// halves its memory, which is what lets an 8k context fit next to the model in 2 GB.
		const context = yield* Effect.acquireRelease(
			Effect.promise(() =>
				model.weights.createContext({
					contextSize: model.contextSize,
					threads: availableParallelism(),
					experimentalKvCacheKeyType: "Q8_0",
					experimentalKvCacheValueType: "Q8_0",
				}),
			),
			(context) => Effect.promise(() => context.dispose()),
		);
		// Recurrent layers can't be rewound, so node-llama-cpp keeps checkpoints to restore from.
		// Bound them: they live in RAM, and the node has little to spare.
		const chat = new LlamaChat({
			contextSequence: context.getSequence({ checkpoints: { max: 4, maxMemory: 64 * 1024 ** 2 } }),
		});
		const lock = yield* Semaphore.make(1);

		/**
		 * Keeps the evaluated tokens when the new prompt extends them, so an agent that resends its
		 * growing conversation only pays for the new part. Anything else starts over, because
		 * recurrent state cannot rewind to a shared prefix. Returns the prompt's length in tokens, and how
		 * many of those are left to read.
		 */
		const prepareSequence = async (history: ChatHistoryItem[], functions: ChatModelFunctions | undefined) => {
			const { contextText } = chat.chatWrapper.generateContextState({
				chatHistory: history,
				availableFunctions: functions,
				documentFunctionParams: true,
			});
			const next = contextText.tokenize(model.weights.tokenizer);
			const current = chat.sequence.contextTokens;
			if (current.length <= next.length && current.every((token, i) => token === next[i])) return { total: next.length, unread: next.length - current.length };
			await chat.sequence.clearHistory();
			return { total: next.length, unread: next.length };
		};

		/** Admits a request: refused when too many are pending, dropped after the deadline. */
		let pending = 0;
		const admit = <A, E>(work: Effect.Effect<A, E>) =>
			Effect.suspend(() => {
				if (pending >= MAX_PENDING) return Effect.fail(busy());
				pending++;
				return work.pipe(
					Effect.timeoutOrElse({ duration: REQUEST_DEADLINE, orElse: () => Effect.fail(busy()) }),
					Effect.ensuring(Effect.sync(() => pending--)),
				);
			});

		/** Runs one generation at a time. `onText` receives the reply while it is generated. */
		const generate = (request: ChatCompletionRequest, onText?: (text: string) => void) => {
			const history = toChatHistory(request.messages);
			const functions = toFunctions(request.tools);
			// Qwen opens each reply with blank lines; drop them before the first visible text.
			let isStarted = false;
			const onTextChunk = (text: string) => {
				const visible = isStarted ? text : text.trimStart();
				if (visible === "") return;
				isStarted = true;
				onText?.(visible);
			};

			const run = Effect.gen(function* () {
				const prompt = yield* Effect.promise(() => prepareSequence(history, functions));
				if (prompt.unread > model.maxPromptTokens) {
					return yield* new PromptTooLong({
						message: `The prompt needs ${prompt.unread} new tokens; this node reads at most ${model.maxPromptTokens} per request.`,
					});
				}
				return yield* untilSettled(
					async (signal): Promise<Completion> =>
						chat
							.generateResponse(history, {
								functions,
								documentFunctionParams: true,
								maxTokens: request.max_completion_tokens ?? request.max_tokens ?? model.maxTokens,
								// Qwen3.5's recommended non-thinking text sampling (model card). Greedy decoding
								// makes a model this small repeat itself until max_tokens.
								temperature: request.temperature ?? 1,
								topP: request.top_p ?? 1,
								topK: 20,
								repeatPenalty: {
									penalty: 1,
									presencePenalty: request.presence_penalty ?? 2,
									frequencyPenalty: request.frequency_penalty ?? 0,
								},
								budgets: { thoughtTokens: 0 },
								onTextChunk,
								signal,
							})
							.then((result) => ({
								...result,
								response: result.response.trimStart(),
								// The sequence grew by what it wrote.
								usage: { prompt_tokens: prompt.total, completion_tokens: Math.max(0, chat.sequence.contextTokens.length - prompt.total) },
							})),
				);
			});
			return admit(lock.withPermit(run));
		};

		const respond = (request: ChatCompletionRequest) => {
			const encode = encoder(model.id);
			if (!request.stream) return generate(request).pipe(Effect.flatMap((result) => HttpServerResponse.json(encode.body(result))));

			const chunks = Stream.callback<object, GenerationError | Busy | PromptTooLong>((queue) =>
				Effect.gen(function* () {
					Queue.offerUnsafe(queue, encode.start);
					const result = yield* generate(request, (text) => Queue.offerUnsafe(queue, encode.text(text)));
					for (const chunk of encode.end(result)) Queue.offerUnsafe(queue, chunk);
					yield* Queue.end(queue);
				}),
			);
			return Effect.succeed(HttpServerResponse.stream(toServerSentEvents(chunks), { contentType: "text/event-stream" }));
		};

		return Llm.of(
			{},
			{
				http: Effect.gen(function* () {
					const request = yield* HttpServerRequest.HttpServerRequest;
					const path = new URL(request.url, "http://actor").pathname;

					if (request.method === "GET" && path === "/v1/models") return yield* HttpServerResponse.json(modelsBody(model.id));
					if (request.method === "POST" && path === "/v1/chat/completions") {
						return yield* respond(yield* HttpServerRequest.schemaBodyJson(ChatCompletionRequest));
					}
					return HttpServerResponse.empty({ status: 404 });
				}).pipe(
					Effect.catchTags({
						SchemaError: (error) => HttpServerResponse.json({ error: { message: error.message } }, { status: 400 }),
						GenerationError: () => HttpServerResponse.json({ error: { message: "Generation failed." } }, { status: 500 }),
						Busy: ({ message }) => HttpServerResponse.json({ error: { message } }, { status: 503, headers: { "retry-after": "60" } }),
						PromptTooLong: ({ message }) => HttpServerResponse.json({ error: { message } }, { status: 413 }),
					}),
				),
			},
		);
	}),
);
