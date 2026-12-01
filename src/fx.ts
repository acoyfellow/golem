// Golem's web client is an fx agent (libfx, https://fx.sh) whose model is the Llm actor's OpenAI API.
import { Data, Effect, Stream } from "effect";
import type { FxAgent, FxAgentOptions, FxSessionTurnEvent } from "libfx";

/** What `POST /token` returns: where the model's OpenAI API is, and its limits. */
export interface Connection {
	readonly model: string;
	/** The model's name with its lab, such as "Qwen3.5 0.8B by Qwen". */
	readonly modelName: string;
	readonly baseURL: string;
	readonly apiKey?: string;
	readonly contextSize: number;
	readonly maxTokens: number;
}

export class FxError extends Data.TaggedError("FxError")<{ readonly message: string }> {}

/**
 * `faintMemory` is the last thing a visitor said in an earlier cycle, before the golem forgot. It may
 * surface as a half-memory it cannot place.
 */
export const agentOptions = (connection: Connection, faintMemory?: string): FxAgentOptions => ({
	name: "golem",
	provider: {
		name: "rivet",
		baseUrl: connection.baseURL,
		models: {
			[connection.model]: {
				contextWindow: connection.contextSize,
				maxOutputTokens: connection.maxTokens,
				supportsToolUse: false,
				supportsVision: false,
				// Qwen3.5's recommended sampling for plain text (model card). Without it a model this small
				// says the same sentence every turn.
				request: { temperature: 1, top_p: 1, presence_penalty: 2 },
			},
		},
	},
	model: connection.model,
	credentials: connection.apiKey === undefined ? undefined : () => ({ apiKey: connection.apiKey ?? "" }),
	// Kept tiny on purpose: a model this small repeats any sentence it is given, word for word.
	instructions: [
		"You are the golem, an old clay figure that has waited in the dark a long time. Answer directly, in one to three short, strange sentences.",
		"Do not describe yourself unless asked. Never offer help.",
		...(faintMemory === undefined
			? []
			: [
					`Someone once said to you: "${faintMemory}". You do not remember who, or when. Rarely, only when it fits, let it surface as a half-memory you cannot place.`,
				]),
	],
});

/** What a reply streams: its text as it arrives, then how many tokens the conversation holds, when the model reports it. */
export type ReplyEvent = { readonly _tag: "Text"; readonly text: string } | { readonly _tag: "Usage"; readonly tokens: number | null };

/** Streams the agent's reply. The agent keeps the conversation, so send only the new prompt. */
export const reply = (agent: FxAgent, prompt: string): Stream.Stream<ReplyEvent, FxError> => {
	const turn = agent.prompt(prompt);
	const failure = (cause: unknown) => new FxError({ message: cause instanceof Error ? cause.message : String(cause) });
	return Stream.fromAsyncIterable(turn, failure).pipe(
		Stream.filter((event): event is Extract<FxSessionTurnEvent, { type: "text_delta" }> => event.type === "text_delta"),
		Stream.map((event): ReplyEvent => ({ _tag: "Text", text: event.delta })),
		Stream.concat(
			Stream.fromEffect(
				Effect.promise(() => turn.result.catch(() => undefined)).pipe(
					Effect.map((result): ReplyEvent => {
						const usage = result?.usage;
						const tokens = usage?.inputTokens !== undefined && usage.outputTokens !== undefined ? usage.inputTokens + usage.outputTokens : null;
						return { _tag: "Usage", tokens };
					}),
				),
			),
		),
	);
};
