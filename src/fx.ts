// Golem's clients are fx agents (libfx, https://fx.sh) whose model is the Llm actor's OpenAI API.
// The web app runs the WebAssembly build, the CLI the native Node build; both share this setup.
import { Data, Stream } from "effect";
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

export const agentOptions = (connection: Connection): FxAgentOptions => ({
	name: "golem",
	provider: {
		name: "golem",
		baseUrl: connection.baseURL,
		models: {
			[connection.model]: {
				contextWindow: connection.contextSize,
				maxOutputTokens: connection.maxTokens,
				supportsToolUse: false,
				supportsVision: false,
			},
		},
	},
	model: connection.model,
	credentials: connection.apiKey === undefined ? undefined : () => ({ apiKey: connection.apiKey ?? "" }),
	instructions: [
		`You are Golem: ${connection.modelName}, running inside a Rivet Actor on a free-tier Rivet Cloud node.`,
		"Answer briefly and plainly.",
	],
});

/** Streams the text of the agent's reply. The agent keeps the conversation, so send only the new prompt. */
export const reply = (agent: FxAgent, prompt: string): Stream.Stream<string, FxError> =>
	Stream.fromAsyncIterable(agent.prompt(prompt), (cause) => new FxError({ message: cause instanceof Error ? cause.message : String(cause) })).pipe(
		Stream.filter((event): event is Extract<FxSessionTurnEvent, { type: "text_delta" }> => event.type === "text_delta"),
		Stream.map((event) => event.delta),
	);
