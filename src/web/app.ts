import { Command, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema, Stream } from "effect";
import { completion, Turn } from "../client.ts";

// MODEL

const Model = Schema.Struct({
	draft: Schema.String,
	turns: Schema.Array(Turn),
	isStreaming: Schema.Boolean,
	error: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

const initialModel: Model = { draft: "", turns: [], isStreaming: false, error: null };

// MESSAGE

export const Message = UiSchema.TaggedEnum({
	ChangedDraft: { value: Schema.String },
	SubmittedDraft: {},
	ClickedNewChat: {},
	ReceivedText: { text: Schema.String },
	Finished: {},
	Failed: { error: Schema.String },
});
export type Message = typeof Message.Type;

// COMMAND

/** Streams the reply to `turns`. A new run interrupts the one before it. */
const Complete = Command.make("Complete", { args: { turns: Schema.Array(Turn) }, stream: true, mode: "switch" }, ({ turns }) =>
	// The app server's `/v1` proxy, so the page needs no key.
	completion({ baseURL: "/v1" }, turns).pipe(
		Stream.map((text) => Message.ReceivedText({ text })),
		Stream.concat(Stream.succeed(Message.Finished())),
		Stream.catch((error) => Stream.succeed(Message.Failed({ error: error.message }))),
	),
);

// UPDATE

const withReply = (model: Model, update: (reply: string) => string): Model => ({
	...model,
	turns: model.turns.map((turn, index) => (index === model.turns.length - 1 ? { ...turn, text: update(turn.text) } : turn)),
});

const update = (model: Model, message: Message): { readonly model: Model; readonly commands?: ReadonlyArray<Command.Command<Message>> } => {
	switch (message._tag) {
		case "ChangedDraft":
			return { model: { ...model, draft: message.value } };
		case "SubmittedDraft": {
			const text = model.draft.trim();
			if (text === "" || model.isStreaming) return { model };
			const turns = [...model.turns, { role: "user" as const, text }];
			return {
				model: { ...model, draft: "", error: null, isStreaming: true, turns: [...turns, { role: "assistant", text: "" }] },
				commands: [Complete.make({ turns })],
			};
		}
		case "ClickedNewChat":
			return { model: initialModel, commands: [Command.interrupt(Complete)] };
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
		h.p.class("subtitle").children("A language model that lives inside a Rivet Actor, on a free-tier node."),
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
	init: ($) => $.set(initialModel),
	update: ($, message) => {
		const { model, commands = [] } = update($.model, message);
		return $.set(model).run(...commands);
	},
	view,
});
