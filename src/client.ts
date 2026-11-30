import { Data, Effect, Schema, Stream } from "effect";

export const Turn = Schema.Struct({ role: Schema.Literals(["user", "assistant"]), text: Schema.String });
export type Turn = typeof Turn.Type;

export class CompletionError extends Data.TaggedError("CompletionError")<{ readonly message: string }> {}

/** One Server-Sent Event of an OpenAI chat completion stream, or the server's error event. */
const Chunk = Schema.fromJsonString(
	Schema.Struct({
		choices: Schema.optional(Schema.Array(Schema.Struct({ delta: Schema.optional(Schema.Struct({ content: Schema.optional(Schema.NullOr(Schema.String)) })) }))),
		error: Schema.optional(Schema.Struct({ message: Schema.String })),
	}),
);

const fail = (message: string) => new CompletionError({ message });

/** Where to send chat completions: an OpenAI `baseURL`, with the key it needs, if any. */
export interface Endpoint {
	readonly baseURL: string;
	readonly apiKey?: string;
}

/** Streams the reply text of one chat completion. */
export const completion = (endpoint: Endpoint, turns: ReadonlyArray<Turn>): Stream.Stream<string, CompletionError> =>
	Stream.unwrap(
		Effect.gen(function* () {
			const response = yield* Effect.tryPromise({
				try: (signal) =>
					fetch(`${endpoint.baseURL}/chat/completions`, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							...(endpoint.apiKey && { authorization: `Bearer ${endpoint.apiKey}` }),
						},
						body: JSON.stringify({ stream: true, messages: turns.map(({ role, text }) => ({ role, content: text })) }),
						signal,
					}),
				catch: () => fail("Could not reach the server."),
			});
			const body = response.body;
			if (!response.ok || body === null) return yield* fail(`The server answered ${response.status}.`);

			return Stream.fromReadableStream({ evaluate: () => body, onError: () => fail("The connection dropped.") }).pipe(
				Stream.decodeText,
				Stream.splitLines,
				Stream.filter((line) => line.startsWith("data: ") && line !== "data: [DONE]"),
				Stream.mapEffect((line) =>
					Schema.decodeUnknownEffect(Chunk)(line.slice("data: ".length)).pipe(
						Effect.mapError(() => fail("The server sent a malformed chunk.")),
						Effect.flatMap((chunk) =>
							chunk.error ? Effect.fail(fail(chunk.error.message)) : Effect.succeed(chunk.choices?.[0]?.delta?.content ?? ""),
						),
					),
				),
				Stream.filter((text) => text.length > 0),
			);
		}),
	);
