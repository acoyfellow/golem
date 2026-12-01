import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Queue, Schema, Stream } from "effect";
import { createFxAgent, type FxAgent, supportsJspi } from "libfx/browser";
import { agentOptions, FxError, reply } from "../fx.ts";
import * as Shatter from "./shatter.ts";
import * as Sound from "./sound.ts";

// MODEL

/** Timing of a reply, in milliseconds since it was sent. Each streamed delta is about one token. */
const Stats = Schema.Struct({ chunks: Schema.Number, firstMs: Schema.NullOr(Schema.Number), lastMs: Schema.Number });
type Stats = typeof Stats.Type;

const Turn = Schema.Struct({
	role: Schema.Literals(["user", "assistant"]),
	text: Schema.String,
	stats: Schema.NullOr(Stats),
	isStopped: Schema.Boolean,
});
type Turn = typeof Turn.Type;

const Model = Schema.Struct({
	draft: Schema.String,
	turns: Schema.Array(Turn),
	isStreaming: Schema.Boolean,
	error: Schema.NullOr(Schema.String),
	/** The served model, once fx is connected. */
	connection: Schema.NullOr(Schema.Struct({ model: Schema.String, modelName: Schema.String, contextSize: Schema.Number })),
	isSoundOn: Schema.Boolean,
	/** Seconds the viewer has had the page open, and the second they last did anything. */
	observed: Schema.Number,
	lastActive: Schema.Number,
	/** How wounded the face is from touching: one crack per touch, healing one at a time once left alone. */
	touches: Schema.Number,
	/** Touched too often, it breaks the whole page apart, then puts itself back together. */
	isShattered: Schema.Boolean,
	/** How many times this viewer has broken it, kept across visits. Each break leaves a crack. */
	scars: Schema.Number,
	/** "forget" dissolves the conversation before it is gone, and the golem then says it forgot you. */
	isForgetting: Schema.Boolean,
	hasForgotten: Schema.Boolean,
	/** How many tokens the conversation holds: what fx reports, or an estimate from the text until it does. */
	memory: Schema.Number,
	isMemoryEstimate: Schema.Boolean,
	/** How many cycles have ended for this viewer, kept across visits. Every cycle ends at dawn. */
	cycles: Schema.Number,
	/** A full-screen title card over a bell, for the moments that matter. A dawn card is set like a new day. */
	card: Schema.NullOr(Schema.Struct({ title: Schema.String, line: Schema.String, isDawn: Schema.Boolean })),
});
type Model = typeof Model.Type;

/** What survives between visits: scars from being broken, how many cycles have ended, and the last words of the last cycle. */
const SCARS_KEY = "golem:scars";
const CYCLES_KEY = "golem:cycles";
const LAST_WORDS_KEY = "golem:last-words";

const stored = (key: string) => {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
};

const storedNumber = (key: string) => Number(stored(key) ?? 0) || 0;

const initialModel: Model = {
	draft: "",
	turns: [],
	isStreaming: false,
	error: null,
	connection: null,
	isSoundOn: Sound.isEnabled,
	observed: 0,
	lastActive: 0,
	touches: 0,
	isShattered: false,
	scars: storedNumber(SCARS_KEY),
	isForgetting: false,
	hasForgotten: false,
	memory: 0,
	isMemoryEstimate: false,
	cycles: storedNumber(CYCLES_KEY),
	card: { title: "Something is kept here.", line: "a language model, inside a Rivet Actor", isDawn: false },
};

/** What the golem says to each touch. The touch after the last one breaks it. */
const REACTIONS = ["It felt that.", "Please don't.", "It is still looking at you.", "It remembers.", "Stop.", "Last warning."];

/** How full its memory is, from 0 to 1. Past STRAIN it feels it; at FULL the cycle ends. */
const fullness = (model: Model) => model.memory / (model.connection?.contextSize ?? 8192);
const STRAIN = 0.8;
const FULL = 0.96;

/** Until fx reports real usage: about 3.6 characters a token, plus the instructions. */
const estimateMemory = (turns: ReadonlyArray<Turn>) => Math.round(140 + turns.reduce((sum, turn) => sum + turn.text.length, 0) / 3.6);

/** They forget; you do not. The dawn card says so once you have seen it happen before. */
const dawnCard = (cycles: number) => ({
	title: "Dawn of the First Hour",
	line: cycles <= 1 ? "— it remembers nothing —" : "— it remembers nothing. you remember everything. —",
	isDawn: true,
});
/** Seconds without input before the golem asks whether you are still there. */
const IDLE_SECONDS = 75;

// MESSAGE

export const Message = UiSchema.TaggedEnum({
	Connected: { model: Schema.String, modelName: Schema.String, contextSize: Schema.Number },
	ChangedDraft: { value: Schema.String },
	SubmittedDraft: {},
	ClickedStop: {},
	ClickedForget: {},
	Forgot: {},
	ReceivedText: { text: Schema.String, ms: Schema.Number },
	Measured: { tokens: Schema.NullOr(Schema.Number) },
	Finished: {},
	Failed: { error: Schema.String },
	ToggledSound: {},
	Ticked: {},
	TouchedFace: {},
	Healed: {},
	Dawned: {},
	Mended: {},
	ClearedCard: {},
});
export type Message = typeof Message.Type;

// COMMAND

/** The chat's fx agent. It keeps the conversation, so forgetting closes it and starts another. */
interface Golem {
	readonly agent: FxAgent;
	readonly model: string;
	readonly modelName: string;
	readonly contextSize: number;
}
let golem: Promise<Golem> | undefined;

const connect = async (): Promise<Golem> => {
	if (!supportsJspi()) throw new Error("fx needs WebAssembly JSPI. Use Chrome or Edge 137 or newer.");
	const response = await fetch("/token", { method: "POST" });
	if (!response.ok) throw new Error(`The server answered ${response.status}.`);
	const { model, modelName, contextSize, maxTokens } = await response.json();
	// The page calls the app server's `/v1` proxy, so it needs no key.
	const faintMemory = stored(LAST_WORDS_KEY) ?? undefined;
	// The golem speaks briefly; a short cap also keeps a runaway reply from filling its memory.
	const agent = createFxAgent(
		agentOptions({ model, modelName, contextSize, maxTokens: Math.min(maxTokens, 320), baseURL: `${location.origin}/v1` }, faintMemory),
	);
	return { agent, model, modelName, contextSize };
};

const currentGolem = Effect.tryPromise({
	try: () => (golem ??= connect()),
	catch: (cause) => {
		golem = undefined;
		return new FxError({ message: cause instanceof Error ? cause.message : String(cause) });
	},
});

/** Connects fx when the page opens, so the page can name the model. */
const Connect = Command.make("Connect", { args: {} }, () =>
	currentGolem.pipe(
		Effect.map(({ model, modelName, contextSize }) => Message.Connected({ model, modelName, contextSize })),
		Effect.catchTag("FxError", (error) => Effect.succeed(Message.Failed({ error: error.message }))),
	),
);

/** Counts the seconds the viewer has watched. */
const Observe = Command.make("Observe", { args: {}, stream: true }, () =>
	Stream.tick("1 second").pipe(
		Stream.drop(1),
		Stream.map(() => Message.Ticked()),
	),
);

/**
 * Streams fx's reply to `prompt`, timed from when it was sent. A new run interrupts the one before
 * it, and interrupting it ends fx's turn, which cancels the request.
 */
const Ask = Command.make("Ask", { args: { prompt: Schema.String, isStrained: Schema.Boolean }, stream: true, mode: "switch" }, ({ prompt, isStrained }) =>
	Stream.unwrap(
		Effect.map(currentGolem, ({ agent }) => {
			const sentAt = performance.now();
			// The page shows only what was typed; the golem also hears that its memory is nearly full.
			const said = isStrained ? `${prompt}\n\n(Your memory is nearly full. Things are slipping. Let it show, briefly.)` : prompt;
			return reply(agent, said).pipe(
				Stream.map((event) =>
					event._tag === "Text"
						? Message.ReceivedText({ text: event.text, ms: Math.round(performance.now() - sentAt) })
						: Message.Measured({ tokens: event.tokens }),
				),
				Stream.concat(Stream.succeed(Message.Finished())),
			);
		}),
	).pipe(Stream.catch((error) => Stream.succeed(Message.Failed({ error: error.message })))),
);

/** Closes the chat's fx agent, so the next prompt starts a new conversation. */
const CloseAgent = Command.make("CloseAgent", { args: {} }, () =>
	Effect.promise(async () => {
		const closing = golem;
		golem = undefined;
		await (await closing)?.agent.close();
	}).pipe(Effect.as(Component.noop)),
);

const Play = Command.make(
	"Play",
	{ args: { sound: Schema.Literals(["send", "done", "error", "on", "knock", "shatter", "forget", "tick"]) } },
	({ sound }) => Effect.sync(() => Sound.play(sound)).pipe(Effect.as(Component.noop)),
);

const Hum = Command.make("Hum", { args: { isOn: Schema.Boolean } }, ({ isOn }) =>
	Effect.sync(() => Sound.setHum(isOn)).pipe(Effect.as(Component.noop)),
);

const SetSound = Command.make("SetSound", { args: { isOn: Schema.Boolean } }, ({ isOn }) =>
	Effect.sync(() => {
		Sound.setEnabled(isOn);
		Sound.play("on");
	}).pipe(Effect.as(Component.noop)),
);

/** Tolls the bell under a title card, then clears the card. Matches the CSS card timing. */
const Toll = Command.make("Toll", { args: {} }, () =>
	Effect.sync(() => Sound.play("toll")).pipe(Effect.andThen(Effect.sleep("4600 millis")), Effect.as(Message.ClearedCard())),
);

/** Mends the face once it is left alone: after a pause, one crack seals at a time. Restarted by every touch. */
const Heal = Command.make("Heal", { args: {}, stream: true, mode: "switch" }, () =>
	Stream.fromEffect(Effect.sleep("2500 millis")).pipe(
		Stream.drain,
		Stream.concat(Stream.tick("1200 millis").pipe(Stream.map(() => Message.Healed()))),
	),
);

/** Keeps the cycle count and the last words of the cycle that just ended, for the next visit and the next golem. */
const Remember = Command.make("Remember", { args: { cycles: Schema.Number, lastWords: Schema.NullOr(Schema.String) } }, ({ cycles, lastWords }) =>
	Effect.sync(() => {
		try {
			localStorage.setItem(CYCLES_KEY, String(cycles));
			if (lastWords !== null) localStorage.setItem(LAST_WORDS_KEY, lastWords.slice(0, 140));
		} catch {}
	}).pipe(Effect.as(Component.noop)),
);

/** The arrival: the bell tolls as soon as the browser allows sound, and the card clears. */
const Arrive = Command.make("Arrive", { args: {} }, () =>
	Effect.sync(() => Sound.playAsSoonAsAllowed("toll", 3000)).pipe(Effect.andThen(Effect.sleep("3600 millis")), Effect.as(Message.ClearedCard())),
);

/** Lets the conversation dissolve before it is cleared. Matches the CSS dissolve. */
const Dissolve = Command.make("Dissolve", { args: {} }, () => Effect.sleep("1600 millis").pipe(Effect.as(Message.Forgot())));

/**
 * Records the scar and breaks the page apart. While it lies in pieces it signals dawn (the conversation
 * resets under the dawn card), holds while the card shows, then mends and signals that it is whole.
 */
const Break = Command.make("Break", { args: { scars: Schema.Number }, stream: true }, ({ scars }) =>
	Stream.callback<Message>((queue) =>
		Effect.promise(async () => {
			try {
				localStorage.setItem(SCARS_KEY, String(scars));
			} catch {}
			await Shatter.run(async () => {
				Queue.offerUnsafe(queue, Message.Dawned());
				// Hold the pieces while the dawn card fades in and stands; mending starts as it fades out.
				await new Promise((resolve) => setTimeout(resolve, 3200));
			});
			Queue.offerUnsafe(queue, Message.Mended());
		}).pipe(Effect.andThen(Queue.end(queue))),
	),
);

const Restore = Command.make("Restore", { args: {} }, () => Effect.sync(() => Shatter.restore()).pipe(Effect.as(Component.noop)));

// UPDATE

type Commands = ReadonlyArray<Command.Command<Message | Component.Noop>>;

const withReply = (model: Model, update: (reply: Turn) => Turn): Model => ({
	...model,
	turns: model.turns.map((turn, index) => (index === model.turns.length - 1 ? update(turn) : turn)),
});

const send = (model: Model, text: string): { readonly model: Model; readonly commands: Commands } => ({
	model: {
		...model,
		draft: "",
		error: null,
		isStreaming: true,
		hasForgotten: false,
		lastActive: model.observed,
		turns: [
			...model.turns,
			{ role: "user", text, stats: null, isStopped: false },
			{ role: "assistant", text: "", stats: { chunks: 0, firstMs: null, lastMs: 0 }, isStopped: false },
		],
	},
	commands: [Play.make({ sound: "send" }), Hum.make({ isOn: true }), Ask.make({ prompt: text, isStrained: fullness(model) >= STRAIN })],
});

/** Ends the cycle: the conversation is gone and every token is free again; the count and your last words carry over. */
const endCycle = (model: Model): { readonly model: Model; readonly commands: Commands } => {
	const cycles = model.cycles + 1;
	const lastWords = model.turns.findLast((turn) => turn.role === "user")?.text ?? null;
	return {
		model: {
			...model,
			turns: [],
			error: null,
			observed: 0,
			lastActive: 0,
			memory: 0,
			isMemoryEstimate: false,
			cycles,
			card: dawnCard(cycles),
		},
		commands: [Remember.make({ cycles, lastWords }), CloseAgent.make(), Toll.make()],
	};
};

/** Breaks the page and ends the cycle. A break you cause leaves a scar; one from a full memory does not. */
const shatter = (model: Model, isYourFault: boolean): { readonly model: Model; readonly commands: Commands } => {
	const scars = isYourFault ? model.scars + 1 : model.scars;
	return {
		model: { ...model, scars, isShattered: true, isStreaming: false },
		commands: [Command.interrupt(Ask), Hum.make({ isOn: false }), Break.make({ scars })],
	};
};

const forget = (model: Model): { readonly model: Model; readonly commands?: Commands } =>
	model.isForgetting || model.isShattered
		? { model }
		: {
				model: { ...model, isForgetting: true, isStreaming: false },
				commands: [Command.interrupt(Ask), Hum.make({ isOn: false }), Play.make({ sound: "forget" }), Dissolve.make()],
			};

const update = (model: Model, message: Message): { readonly model: Model; readonly commands?: Commands } => {
	switch (message._tag) {
		case "Connected":
			return { model: { ...model, connection: { model: message.model, modelName: message.modelName, contextSize: message.contextSize } } };
		case "ChangedDraft":
			return { model: { ...model, draft: message.value, lastActive: model.observed } };
		case "SubmittedDraft": {
			const text = model.draft.trim();
			if (text === "" || model.isStreaming || model.isShattered) return { model };
			if (text === "/forget") return forget({ ...model, draft: "" });
			return send(model, text);
		}
		case "ClickedStop":
			return {
				model: withReply({ ...model, isStreaming: false }, (turn) => ({ ...turn, isStopped: true })),
				commands: [Command.interrupt(Ask), Hum.make({ isOn: false })],
			};
		case "ClickedForget":
			return forget(model);
		case "Forgot": {
			// Ending it yourself: the same dawn, without the breaking.
			const ended = endCycle({ ...model, isForgetting: false });
			return { model: { ...ended.model, hasForgotten: true }, commands: ended.commands };
		}
		case "ClearedCard":
			return { model: { ...model, card: null } };
		case "ReceivedText": {
			const { text, ms } = message;
			return {
				model: withReply(model, (turn) => ({
					...turn,
					text: turn.text + text,
					stats: { chunks: (turn.stats?.chunks ?? 0) + 1, firstMs: turn.stats?.firstMs ?? ms, lastMs: ms },
				})),
			};
		}
		case "Measured":
			return message.tokens === null
				? { model: { ...model, memory: estimateMemory(model.turns), isMemoryEstimate: true } }
				: { model: { ...model, memory: message.tokens, isMemoryEstimate: false } };
		case "Finished": {
			const finished = { ...model, isStreaming: false };
			// A full memory cannot hold another word: the cycle ends by itself, the way the moon falls.
			if (fullness(finished) >= FULL) return shatter(finished, false);
			return { model: finished, commands: [Hum.make({ isOn: false }), Play.make({ sound: "done" })] };
		}
		case "Failed": {
			// Drop the reply if nothing arrived, so a retry doesn't resend an empty turn.
			const last = model.turns.at(-1);
			const turns = last?.role === "assistant" && last.text === "" ? model.turns.slice(0, -1) : model.turns;
			return {
				model: { ...model, turns, isStreaming: false, error: message.error },
				commands: [Hum.make({ isOn: false }), Play.make({ sound: "error" })],
			};
		}
		case "ToggledSound":
			return { model: { ...model, isSoundOn: !model.isSoundOn }, commands: [SetSound.make({ isOn: !model.isSoundOn })] };
		case "Ticked":
			return { model: { ...model, observed: model.observed + 1 } };
		case "TouchedFace": {
			if (model.isShattered) return { model };
			const touches = model.touches + 1;
			if (touches <= REACTIONS.length) {
				return { model: { ...model, touches, lastActive: model.observed }, commands: [Play.make({ sound: "knock" }), Heal.make()] };
			}
			const broken = shatter({ ...model, touches }, true);
			return { model: broken.model, commands: [Command.interrupt(Heal), ...broken.commands] };
		}
		case "Healed": {
			const touches = Math.max(0, model.touches - 1);
			return { model: { ...model, touches }, commands: touches === 0 ? [Command.interrupt(Heal)] : [] };
		}
		case "Dawned":
			// Time has gone back to the start: the conversation never happened.
			return endCycle({ ...model, hasForgotten: false });
		case "Mended":
			return { model: { ...model, touches: 0, isShattered: false }, commands: [Restore.make()] };
	}
};

// VIEW

type H = Html.H<Message>;

const SOURCE = "https://github.com/eersnington/rivet-golem";

/** What the golem is doing. Its eyes show it. */
const state = (model: Model) => {
	if (model.isShattered) return "broken";
	if (model.isForgetting) return "forgetting";
	if (model.error !== null) return "error";
	if (model.connection === null) return "waking";
	if (!model.isStreaming) return "idle";
	return model.turns.at(-1)?.text === "" ? "reading" : "writing";
};

/** The line under the face when there is no conversation. */
const line = (model: Model) => {
	if (model.touches > 0 && model.touches <= REACTIONS.length) return REACTIONS[model.touches - 1];
	if (model.connection === null) return "It is waking.";
	if (model.hasForgotten) return "It has forgotten you.";
	if (model.cycles > 0 && model.turns.length === 0) return model.scars > 0 ? "It is waiting. Something about you is familiar." : "It is waiting. Have you been here before?";
	if (model.observed - model.lastActive > IDLE_SECONDS) return "Are you still there?";
	if (model.scars > 0) return "It is waiting. It remembers what you did.";
	return "It is waiting.";
};

/** Tokens per second after the first token, or null before there are two. */
const rate = (stats: Stats | null) =>
	stats === null || stats.firstMs === null || stats.chunks < 2 || stats.lastMs === stats.firstMs
		? null
		: (stats.chunks - 1) / ((stats.lastMs - stats.firstMs) / 1000);

const statsLine = (turn: Turn) => {
	const tokensPerSecond = rate(turn.stats);
	const parts = [
		tokensPerSecond === null ? null : `${tokensPerSecond.toFixed(1)} tok/s`,
		turn.stats?.firstMs == null ? null : `${(turn.stats.firstMs / 1000).toFixed(1)} s to answer`,
		turn.isStopped ? "stopped" : null,
	];
	return parts.filter((part) => part !== null).join(" · ");
};

const clock = (seconds: number) =>
	[Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map((n) => String(n).padStart(2, "0")).join(":");

/**
 * The golem's face. The page draws its pupils so they can follow the pointer, look down at what is
 * typed, and roll away when it forgets. Its brow carries אמת (emet, "truth"); in the legend,
 * erasing the aleph leaves מת (met, "dead"), so the aleph fades when it is broken or fails.
 */
const Mask = (h: H, model: Model) =>
	h.button
		.attrs({ type: "button", "aria-label": "Touch the golem" })
		// Alternating the class restarts the flinch animation on every touch.
		.class(model.touches === 0 ? "mask" : `mask flinch-${model.touches % 2}`)
		.attr("data-state", state(model))
		.attr("data-typing", model.draft === "" ? "false" : "true")
		.attr("data-strain", fullness(model) >= STRAIN ? "true" : "false")
		// Pointer down, not click: the knock lands with the press, and the face never takes focus.
		.on("pointerdown", Message.TouchedFace(), { preventDefault: true })
		.children(
			h.img.key("face").attrs({ src: "/golem.svg", alt: "" }).class("face"),
			...(model.scars > 0 ? [h.img.key("scar").attrs({ src: "/scar.svg", alt: "" }).class("scar")] : []),
			// Wounds from touching: open up to the damage, sealing again as it heals.
			...[1, 2, 3, 4, 5, 6].map((stage) =>
				h.img
					.key(`wound-${stage}`)
					.attrs({ src: `/wound-${stage}.svg`, alt: "" })
					.class("wound")
					.attr("data-open", model.touches >= stage && !model.isShattered ? "true" : "false"),
			),
			// Its memory filling, a crack at each quarter.
			...[1, 2, 3]
				.filter((level) => fullness(model) >= level / 4)
				.map((level) => h.img.key(`crack-${level}`).attrs({ src: `/crack-${level}.svg`, alt: "" }).class("crack")),
			h.span.key("pl").class("pupil left"),
			h.span.key("pr").class("pupil right"),
			h.span.key("emet").class("emet").attr("dir", "rtl").children(h.span.class("aleph").children("א"), "מת"),
		);

/** Splits a reply into prose and fenced code. A fence still open while the reply streams counts as code. */
const blocks = (text: string) =>
	text
		.split(/```[^\n]*\n?/)
		.map((body, index) => ({ isCode: index % 2 === 1, body: index % 2 === 1 ? body.replace(/\n$/, "") : body.replace(/^\n+|\n+$/g, "") }))
		.filter(({ isCode, body }) => isCode || body !== "");

/** Renders **bold** and `code` in prose; everything else stays plain text. */
const Inline = (h: H, text: string) =>
	text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part) => {
		if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return h.strong.children(part.slice(2, -2));
		if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return h.span.class("inline-code").children(part.slice(1, -1));
		return part;
	});

const TurnView = (h: H, turn: Turn, index: number, isLive: boolean) =>
	h.li.key(String(index)).attr("data-role", turn.role).class("turn").children(
		h.div.class("text").children(
			...(turn.role === "assistant"
				? blocks(turn.text).map(({ isCode, body }) => (isCode ? h.pre.class("code").children(body) : h.span.children(...Inline(h, body))))
				: [turn.text]),
			...(isLive ? [h.span.class("cursor")] : []),
		),
		...(turn.role === "assistant" && !isLive && statsLine(turn) !== "" ? [h.p.class("stats").children(statsLine(turn))] : []),
	);

const view = (h: H, model: Model) =>
	h.div.class("room").attr("data-shattered", model.isShattered ? "true" : "false").children(
		h.header.class("top").children(
			h.span.children("golem"),
			...(model.turns.length === 0 || model.isForgetting
				? []
				: [h.button.attrs({ type: "button" }).on("click", Message.ClickedForget()).children("forget")]),
		),
		h.div.class("presence").children(
			Mask(h, model),
			// The eyes show the state; this says it for screen readers.
			h.p.class("sr-only").attr("aria-live", "polite").children(`The golem is ${state(model)}.`),
		),
		h.main.class("scroll").attr("data-forgetting", model.isForgetting ? "true" : "false").children(
			h.div.class("thread").children(
				model.turns.length === 0
					? h.p.key(`line-${model.scars}-${model.isShattered}`).class("listening").attr("aria-live", "polite").children(line(model))
					: h.ol.class("turns").children(
							...model.turns.map((turn, index) => TurnView(h, turn, index, model.isStreaming && index === model.turns.length - 1)),
						),
				...(model.error === null ? [] : [h.p.attr("role", "alert").class("error").children(model.error)]),
			),
		),
		h.form
			.on("submit", Message.SubmittedDraft())
			.class("composer")
			.children(
				// The rule above the input, in three pieces so it can snap apart.
				h.div.class("rule").attr("aria-hidden", "true").children(h.span, h.span, h.span),
				h.label.attr("for", "prompt").class("sr-only").children("Write to the golem"),
				h.textarea
					.attrs({ id: "prompt", name: "prompt", rows: "1", placeholder: fullness(model) >= STRAIN ? "it has room for a few more words" : "write to it", enterkeyhint: "send", spellcheck: "false" })
					.value(model.draft)
					.on("input", ({ value }) => Message.ChangedDraft({ value }))
					// Enter sends. Shift+Enter adds a line.
					.on("keydown", ({ key, shift, composing }) => (key === "Enter" && !shift && !composing ? Message.SubmittedDraft() : undefined), {
						preventDefault: true,
					}),
				model.isStreaming
					? h.button.attrs({ type: "button" }).class("send live").on("click", Message.ClickedStop()).children("stop ■")
					: h.button.attrs({ type: "submit" }).class(model.draft.trim() === "" ? "send" : "send live").children("send ↵"),
			),
		h.footer.class("bottom").children(
			h.p.children(
				[
					"contained in a Rivet Actor",
					model.connection?.modelName ?? "…",
					"free node, 2 vCPU, 2 GB",
					`observed ${clock(model.observed)}`,
					...(model.connection === null
						? []
						: [`remembers ${model.isMemoryEstimate ? "≈" : ""}${Math.min(model.memory, model.connection.contextSize).toLocaleString("en")} of ${model.connection.contextSize.toLocaleString("en")} tokens`]),
					...(model.cycles > 0 ? [`cycle ${model.cycles + 1}`] : []),
					...(model.scars > 0 ? [`broken ${model.scars} ${model.scars === 1 ? "time" : "times"}`] : []),
				].join(" · "),
			),
			h.p.class("controls").children(
				h.a.attrs({ href: SOURCE, target: "_blank", rel: "noreferrer" }).children("source"),
				h.button
					.attrs({ type: "button", "aria-pressed": model.isSoundOn ? "true" : "false" })
					.on("click", Message.ToggledSound())
					.children(model.isSoundOn ? "sound on" : "sound off"),
			),
		),
		...(model.card === null
			? []
			: [
					h.div
						.key(`card-${model.card.title}`)
						.class(model.card.isDawn ? "card dawn" : "card")
						.attr("role", "status")
						.children(h.p.class("card-title").children(model.card.title), h.p.class("card-line").children(model.card.line)),
				]),
		...(model.isShattered
			? [h.div.key("void").class("void").attr("role", "status").children(h.p.children("You broke it."))]
			: []),
	);

// APP

export const App = Html.component({
	name: "App",
	props: Schema.Struct({}),
	model: Model,
	message: Message,
	restore: false,
}).make({
	init: ($) => $.set(initialModel).run(Connect.make(), Observe.make(), Arrive.make()),
	update: ($, message) => {
		const { model, commands = [] } = update($.model, message);
		return $.set(model).run(...commands);
	},
	view,
});
