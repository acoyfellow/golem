// The OpenAI Chat Completions codec: requests become node-llama-cpp history and functions, and
// node-llama-cpp results become OpenAI responses and stream chunks.
import { Cause, Schema, Stream } from "effect";
import type {
	ChatHistoryItem,
	ChatModelFunctionCall,
	ChatModelFunctions,
	ChatModelResponse,
	GbnfJsonSchema,
	LlamaChatResponse,
} from "node-llama-cpp";

// REQUEST

const Content = Schema.NullOr(
	Schema.Union([Schema.String, Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }))]),
);

const ToolCall = Schema.Struct({
	id: Schema.String,
	function: Schema.Struct({ name: Schema.String, arguments: Schema.fromJsonString(Schema.Unknown) }),
});

const Message = Schema.Struct({
	role: Schema.Literals(["system", "developer", "user", "assistant", "tool"]),
	content: Schema.optional(Content),
	tool_calls: Schema.optional(Schema.Array(ToolCall)),
	tool_call_id: Schema.optional(Schema.String),
});
type Message = typeof Message.Type;

const Tool = Schema.Struct({
	function: Schema.Struct({
		name: Schema.String,
		description: Schema.optional(Schema.String),
		parameters: Schema.optional(Schema.Unknown),
	}),
});
type Tool = typeof Tool.Type;

export const ChatCompletionRequest = Schema.Struct({
	messages: Schema.Array(Message),
	tools: Schema.optional(Schema.Array(Tool)),
	stream: Schema.optional(Schema.Boolean),
	max_tokens: Schema.optional(Schema.Int),
	max_completion_tokens: Schema.optional(Schema.Int),
	temperature: Schema.optional(Schema.Number),
	top_p: Schema.optional(Schema.Number),
	presence_penalty: Schema.optional(Schema.Number),
	frequency_penalty: Schema.optional(Schema.Number),
});
export type ChatCompletionRequest = typeof ChatCompletionRequest.Type;

const textOf = (content: Message["content"]) =>
	typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("");

const endsWithCall = (item: ChatHistoryItem | undefined): item is ChatModelResponse => {
	const last = item?.type === "model" ? item.response.at(-1) : undefined;
	return typeof last === "object" && last.type === "functionCall";
};

/**
 * Converts OpenAI messages to node-llama-cpp history, ending with the model turn to generate.
 * node-llama-cpp keeps a call, its result and what the model says next in one model turn, so an
 * assistant message after tool results continues the turn that made the calls.
 */
export function toChatHistory(messages: ReadonlyArray<Message>): ChatHistoryItem[] {
	const results = new Map(messages.filter((m) => m.role === "tool").map((m) => [m.tool_call_id, textOf(m.content)]));
	const history: ChatHistoryItem[] = [];

	for (const message of messages) {
		const text = textOf(message.content);
		switch (message.role) {
			case "system":
			case "developer":
				history.push({ type: "system", text });
				break;
			case "user":
				history.push({ type: "user", text });
				break;
			case "assistant": {
				const calls = (message.tool_calls ?? []).map(
					(call): ChatModelFunctionCall => ({
						type: "functionCall",
						name: call.function.name,
						params: call.function.arguments,
						result: results.get(call.id) ?? "",
					}),
				);
				const response = text ? [text, ...calls] : calls;
				const previous = history.at(-1);
				if (endsWithCall(previous)) history[history.length - 1] = { type: "model", response: [...previous.response, ...response] };
				else history.push({ type: "model", response });
				break;
			}
		}
	}

	// After tool results the model continues its own turn. Otherwise it starts a new one.
	if (!endsWithCall(history.at(-1))) history.push({ type: "model", response: [] });
	return history;
}

export function toFunctions(tools: ReadonlyArray<Tool> | undefined): ChatModelFunctions | undefined {
	if (!tools?.length) return undefined;
	return Object.fromEntries(
		tools.map(({ function: { name, description, parameters } }) => [name, { description, params: toGrammar(parameters) }]),
	);
}

interface JsonSchema {
	type?: string | string[];
	description?: string;
	const?: string | number | boolean | null;
	enum?: Array<string | number | boolean | null>;
	anyOf?: JsonSchema[];
	oneOf?: JsonSchema[];
	properties?: Record<string, JsonSchema>;
	required?: string[];
	additionalProperties?: boolean | JsonSchema;
	items?: JsonSchema;
}

const SCALARS = ["string", "number", "integer", "boolean", "null"] as const;
type Scalar = (typeof SCALARS)[number];
const isScalar = (type: unknown): type is Scalar => SCALARS.includes(type as Scalar);
const NULL: GbnfJsonSchema = { type: "null" };

/**
 * Reduces a tool's JSON Schema to what node-llama-cpp turns into a grammar. A grammar object
 * requires every property, so optional properties become nullable and their nulls are dropped
 * from the call (`toParams`). Anything unknown accepts any scalar.
 */
function toGrammar(input: unknown): GbnfJsonSchema {
	const schema = (input ?? {}) as JsonSchema;
	const { description } = schema;
	const variants = schema.anyOf ?? schema.oneOf;

	if (schema.const !== undefined) return { description, const: schema.const };
	if (schema.enum) return { description, enum: schema.enum };
	if (variants) return { description, oneOf: variants.map(toGrammar) };
	if (Array.isArray(schema.type)) return { description, oneOf: schema.type.map((type) => toGrammar({ ...schema, type })) };
	if (schema.type === "object" || schema.properties) {
		const required = new Set(schema.required ?? []);
		const properties = Object.fromEntries(
			Object.entries(schema.properties ?? {}).map(([key, value]) => [
				key,
				required.has(key) ? toGrammar(value) : { oneOf: [toGrammar(value), NULL] },
			]),
		);
		const additional = schema.additionalProperties;
		return {
			description,
			type: "object",
			properties,
			additionalProperties: typeof additional === "object" ? toGrammar(additional) : (additional ?? !schema.properties),
		};
	}
	if (schema.type === "array") return { description, type: "array", items: toGrammar(schema.items) };
	if (isScalar(schema.type)) return { description, type: schema.type };
	return { description, type: [...SCALARS] };
}

// RESPONSE

export type Result = LlamaChatResponse<ChatModelFunctions>;
/** A finished reply with the tokens it used: the whole prompt it was given, and what it wrote. */
export type Completion = Result & { readonly usage: { readonly prompt_tokens: number; readonly completion_tokens: number } };

const usageOf = (completion: Completion) => ({ ...completion.usage, total_tokens: completion.usage.prompt_tokens + completion.usage.completion_tokens });
type FinishReason = "stop" | "length" | "tool_calls";

/** Drops the nulls that stand for optional parameters the model left out. */
const toParams = (params: unknown) =>
	params !== null && typeof params === "object" && !Array.isArray(params)
		? Object.fromEntries(Object.entries(params).filter(([, value]) => value !== null))
		: (params ?? {});

const toolCalls = (result: Result) =>
	(result.functionCalls ?? []).map((call, index) => ({
		index,
		id: `call_${crypto.randomUUID()}`,
		type: "function",
		function: { name: call.functionName, arguments: JSON.stringify(toParams(call.params)) },
	}));

const finishReason = (result: Result): FinishReason =>
	result.functionCalls?.length ? "tool_calls" : result.metadata.stopReason === "maxTokens" ? "length" : "stop";

/** Encodes one completion. Every chunk and the final body share its id and timestamp. */
export function encoder(model: string) {
	const head = { id: `chatcmpl-${crypto.randomUUID()}`, created: Math.floor(Date.now() / 1000), model };
	const chunk = (delta: object, finish_reason: FinishReason | null = null) => ({
		...head,
		object: "chat.completion.chunk",
		choices: [{ index: 0, delta, finish_reason }],
	});

	return {
		start: chunk({ role: "assistant", content: "" }),
		text: (content: string) => chunk({ content }),
		end: (result: Completion) => {
			const calls = toolCalls(result);
			// The last chunk carries the usage, as OpenAI's does when a client asks for it.
			const done = { ...chunk({}, finishReason(result)), usage: usageOf(result) };
			return calls.length > 0 ? [chunk({ tool_calls: calls }), done] : [done];
		},
		body: (result: Completion) => {
			const calls = toolCalls(result);
			const message = { role: "assistant", content: result.response, ...(calls.length > 0 && { tool_calls: calls }) };
			return { ...head, object: "chat.completion", choices: [{ index: 0, message, finish_reason: finishReason(result) }], usage: usageOf(result) };
		},
	};
}

export const modelsBody = (model: string) => ({ object: "list", data: [{ id: model, object: "model" }] });

/**
 * Encodes chunks as Server-Sent Events, ending with `[DONE]` like OpenAI. A failure after the
 * stream started becomes an `error` event. Comment lines every 15 seconds keep proxies from
 * closing the stream while a long prompt is read on a slow CPU.
 */
export const toServerSentEvents = <E>(chunks: Stream.Stream<object, E>) =>
	chunks.pipe(
		Stream.catchCause((cause) => {
			const error = Cause.squash(cause);
			return Stream.succeed({ error: { message: error instanceof Error ? error.message : "Generation failed." } });
		}),
		Stream.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
		Stream.concat(Stream.make("data: [DONE]\n\n")),
		Stream.merge(Stream.tick("15 seconds").pipe(Stream.map(() => ": keepalive\n\n")), { haltStrategy: "left" }),
		Stream.encodeText,
	);
