// The Golem CLI: chat with the model, or ask it one question.
//   pnpm golem chat [--url https://<cluster>.onrivet.dev]
//   pnpm golem ask "Why is pi irrational?"
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Config, Data, Effect, Schema, Stream, Terminal } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { completion, type Endpoint, type Turn } from "./client.ts";

class ConnectError extends Data.TaggedError("ConnectError")<{ readonly message: string }> {}

const url = Flag.String("url").pipe(
	Flag.withDescription("The app's URL. Defaults to LLM_ACTOR_URL, then http://localhost:8080."),
	Flag.withFallbackConfig(Config.String("LLM_ACTOR_URL")),
	Flag.withDefault("http://localhost:8080"),
);

const Connection = Schema.Struct({ baseURL: Schema.String, apiKey: Schema.String });

/** Gets the API's `baseURL` and a one-hour key scoped to the model's actor. */
const connect = (url: string) =>
	Effect.tryPromise({
		try: async (signal) => {
			const response = await fetch(`${url}/token`, { method: "POST", signal });
			if (!response.ok) throw new Error(String(response.status));
			return response.json();
		},
		catch: () => new ConnectError({ message: `Could not get a key from ${url}/token.` }),
	}).pipe(
		Effect.flatMap(Schema.decodeUnknownEffect(Connection)),
		Effect.mapError((error) => (error instanceof ConnectError ? error : new ConnectError({ message: `${url}/token sent an unexpected answer.` }))),
	);

/** Prints a reply while it streams and returns its text. */
const reply = (endpoint: Endpoint, turns: ReadonlyArray<Turn>) =>
	Effect.gen(function* () {
		const terminal = yield* Terminal.Terminal;
		const text = yield* completion(endpoint, turns).pipe(
			Stream.tap((chunk) => terminal.display(chunk)),
			Stream.runFold(
				() => "",
				(text, chunk) => text + chunk,
			),
		);
		yield* terminal.display("\n");
		return text;
	});

const printError = (error: { readonly message: string }) =>
	Effect.gen(function* () {
		const terminal = yield* Terminal.Terminal;
		yield* terminal.display(`\nError: ${error.message}\n`);
	});

const ask = Command.make("ask", { url, prompt: Argument.String("prompt") }, ({ url, prompt }) =>
	Effect.gen(function* () {
		const endpoint = yield* connect(url);
		yield* reply(endpoint, [{ role: "user", text: prompt }]);
	}).pipe(Effect.catchTags({ ConnectError: printError, CompletionError: printError })),
).pipe(Command.withDescription("Ask the model one question."));

const chat = Command.make("chat", { url }, ({ url }) =>
	Effect.gen(function* () {
		const terminal = yield* Terminal.Terminal;
		const endpoint = yield* connect(url);
		yield* terminal.display(`Connected to ${url}. Ctrl+D quits.\n`);

		let turns: ReadonlyArray<Turn> = [];
		while (true) {
			yield* terminal.display("\n› ");
			const prompt = (yield* terminal.readLine).trim();
			if (prompt === "") continue;
			const asked = [...turns, { role: "user" as const, text: prompt }];
			const text = yield* reply(endpoint, asked).pipe(
				Effect.catchTag("CompletionError", (error) => printError(error).pipe(Effect.as(null))),
			);
			if (text !== null) turns = [...asked, { role: "assistant", text }];
		}
	}).pipe(Effect.catchTags({ ConnectError: printError, QuitError: () => Effect.void })),
).pipe(Command.withDescription("Chat with the model. The conversation lasts until you quit."));

const cli = Command.make("golem").pipe(
	Command.withDescription("Talk to Golem, a language model that lives inside a Rivet Actor."),
	Command.withSubcommands([chat, ask]),
);

Command.run(cli, { version: "0.1.0" }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
