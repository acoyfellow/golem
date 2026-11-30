import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema, Stream } from "effect";
import { createFxAgent, type FxAgent, supportsJspi } from "libfx/browser";
import { agentOptions, FxError, reply } from "../fx.ts";

// MODEL

const Turn = Schema.Struct({ role: Schema.Literals(["user", "assistant"]), text: Schema.String });
type Turn = typeof Turn.Type;

const Model = Schema.Struct({
	draft: Schema.String,
	turns: Schema.Array(Turn),
	isStreaming: Schema.Boolean,
	error: Schema.NullOr(Schema.String),
	/** The model and its lab, once fx is connected. */
	modelName: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

const initialModel: Model = { draft: "", turns: [], isStreaming: false, error: null, modelName: null };

// MESSAGE

export const Message = UiSchema.TaggedEnum({
	Connected: { modelName: Schema.String },
	ChangedDraft: { value: Schema.String },
	SubmittedDraft: {},
	ClickedNewChat: {},
	ReceivedText: { text: Schema.String },
	Finished: {},
	Failed: { error: Schema.String },
});
export type Message = typeof Message.Type;

// COMMAND

/** The chat's fx agent. It keeps the conversation, so a new chat closes it and starts another. */
interface Golem {
	readonly agent: FxAgent;
	readonly modelName: string;
}
let golem: Promise<Golem> | undefined;

const connect = async (): Promise<Golem> => {
	if (!supportsJspi()) throw new Error("fx needs WebAssembly JSPI. Use Chrome or Edge 137 or newer.");
	const response = await fetch("/token", { method: "POST" });
	if (!response.ok) throw new Error(`The server answered ${response.status}.`);
	const { model, modelName, contextSize, maxTokens } = await response.json();
	// The page calls the app server's `/v1` proxy, so it needs no key.
	const agent = createFxAgent(agentOptions({ model, modelName, contextSize, maxTokens, baseURL: `${location.origin}/v1` }));
	return { agent, modelName };
};

const currentGolem = Effect.tryPromise({
	try: () => (golem ??= connect()),
	catch: (cause) => {
		golem = undefined;
		return new FxError({ message: cause instanceof Error ? cause.message : String(cause) });
	},
});

/** Connects fx when the page opens, so the header can name the model. */
const Connect = Command.make("Connect", { args: {} }, () =>
	currentGolem.pipe(
		Effect.map(({ modelName }) => Message.Connected({ modelName })),
		Effect.catchTag("FxError", (error) => Effect.succeed(Message.Failed({ error: error.message }))),
	),
);

/** Streams fx's reply to `prompt`. A new run interrupts the one before it. */
const Ask = Command.make("Ask", { args: { prompt: Schema.String }, stream: true, mode: "switch" }, ({ prompt }) =>
	Stream.unwrap(Effect.map(currentGolem, ({ agent }) => reply(agent, prompt))).pipe(
		Stream.map((text) => Message.ReceivedText({ text })),
		Stream.concat(Stream.succeed(Message.Finished())),
		Stream.catch((error) => Stream.succeed(Message.Failed({ error: error.message }))),
	),
);

/** Closes the chat's fx agent, so the next prompt starts a new conversation. */
const CloseAgent = Command.make("CloseAgent", { args: {} }, () =>
	Effect.promise(async () => {
		const closing = golem;
		golem = undefined;
		await (await closing)?.agent.close();
	}).pipe(Effect.as(Component.noop)),
);

// UPDATE

const withReply = (model: Model, update: (reply: string) => string): Model => ({
	...model,
	turns: model.turns.map((turn, index) => (index === model.turns.length - 1 ? { ...turn, text: update(turn.text) } : turn)),
});

type Commands = ReadonlyArray<Command.Command<Message | Component.Noop>>;

const update = (model: Model, message: Message): { readonly model: Model; readonly commands?: Commands } => {
	switch (message._tag) {
		case "Connected":
			return { model: { ...model, modelName: message.modelName } };
		case "ChangedDraft":
			return { model: { ...model, draft: message.value } };
		case "SubmittedDraft": {
			const text = model.draft.trim();
			if (text === "" || model.isStreaming) return { model };
			return {
				model: {
					...model,
					draft: "",
					error: null,
					isStreaming: true,
					turns: [...model.turns, { role: "user", text }, { role: "assistant", text: "" }],
				},
				commands: [Ask.make({ prompt: text })],
			};
		}
		case "ClickedNewChat":
			return { model: { ...initialModel, modelName: model.modelName }, commands: [Command.interrupt(Ask), CloseAgent.make()] };
		case "ReceivedText":
			return { model: withReply(model, (reply) => reply + message.text) };
		case "Finished":
			return { model: { ...model, isStreaming: false } };
		case "Failed": {
			// Drop the reply if nothing arrived, so a retry doesn't resend an empty turn.
			const last = model.turns.at(-1);
			const turns = last?.role === "assistant" && last.text === "" ? model.turns.slice(0, -1) : model.turns;
			return { model: { ...model, turns, isStreaming: false, error: message.error } };
		}
	}
};

// VIEW

type H = Html.H<Message>;

const TurnView = (h: H, turn: Turn, index: number, isStreaming: boolean) =>
	h.li
		.key(String(index))
		.attr("data-role", turn.role)
		.class("turn")
		.children(turn.text === "" && isStreaming ? h.span.class("pending").children("Reading the prompt…") : turn.text);

const view = (h: H, model: Model) =>
	h.main.class("app").children(
		h.header.class("header").children(
			h.div.class("brand").children(
				h.img.attrs({ src: "/golem.svg", alt: "", width: "36", height: "36" }).class("logo"),
				h.h1.children("Golem"),
			),
			h.button.attrs({ type: "button" }).on("click", Message.ClickedNewChat()).class("clear").children("New chat"),
		),
		h.p
			.class("subtitle")
			.children(
				model.modelName === null
					? "Connecting…"
					: `${model.modelName} · inside a Rivet Actor on Rivet Cloud · talking through fx`,
			),
		model.turns.length === 0
			? h.p.class("empty").children("Ask anything. The model runs on the node's CPU, so replies come at a few words a second.")
			: h.ol.class("turns").children(...model.turns.map((turn, index) => TurnView(h, turn, index, model.isStreaming))),
		...(model.error === null ? [] : [h.p.attr("role", "alert").class("error").children(model.error)]),
		h.form
			.on("submit", Message.SubmittedDraft())
			.class("composer")
			.children(
				h.label.attr("for", "prompt").class("sr-only").children("Message"),
				h.textarea
					.attrs({ id: "prompt", name: "prompt", rows: "2", placeholder: "Why is pi irrational?", enterkeyhint: "send" })
					.value(model.draft)
					.on("input", ({ value }) => Message.ChangedDraft({ value }))
					// Enter sends. Shift+Enter adds a line.
					.on("keydown", ({ key, shift, composing }) => (key === "Enter" && !shift && !composing ? Message.SubmittedDraft() : undefined), {
						preventDefault: true,
					}),
				h.button.attrs({ type: "submit" }).class("send").children(model.isStreaming ? "Writing…" : "Send"),
			),
	);

// APP

export const App = Html.component({
	name: "App",
	props: Schema.Struct({}),
	model: Model,
	message: Message,
	restore: false,
}).make({
	init: ($) => $.set(initialModel).run(Connect.make()),
	update: ($, message) => {
		const { model, commands = [] } = update($.model, message);
		return $.set(model).run(...commands);
	},
	view,
});
