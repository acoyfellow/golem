import { Command, Component, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import * as Shatter from "./shatter.ts"
import * as Sound from "./sound.ts"

const Stats = Schema.Struct({
  chunks: Schema.Number,
  firstMs: Schema.NullOr(Schema.Number),
  lastMs: Schema.Number
})
type Stats = typeof Stats.Type

const TraceItem = Schema.Struct({
  kind: Schema.Literals(["warden", "clay", "linux"]),
  label: Schema.String,
  detail: Schema.String,
  blocked: Schema.optional(Schema.Boolean),
  ms: Schema.optional(Schema.Number),
  us: Schema.optional(Schema.Number),
  output: Schema.optional(Schema.String),
  svg: Schema.optional(Schema.String)
})
type TraceItem = typeof TraceItem.Type

const ClaySkill = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  code: Schema.String,
  runs: Schema.Number,
  lastMs: Schema.Number,
  createdAt: Schema.Number
})
type ClaySkill = typeof ClaySkill.Type

const WardenEntry = Schema.Struct({
  id: Schema.Number,
  stepText: Schema.String,
  action: Schema.String,
  route: Schema.String,
  latencyUs: Schema.Number,
  createdAt: Schema.Number
})
type WardenEntry = typeof WardenEntry.Type

const Turn = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  traces: Schema.Array(TraceItem),
  stats: Schema.NullOr(Stats),
  isStopped: Schema.Boolean
})
type Turn = typeof Turn.Type

const ChorusCell = Schema.Struct({
  idx: Schema.Number,
  golemId: Schema.String,
  text: Schema.String,
  ttftMs: Schema.NullOr(Schema.Number),
  tokens: Schema.Number,
  done: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})
type ChorusCell = typeof ChorusCell.Type

const Model = Schema.Struct({
  golemId: Schema.String,
  draft: Schema.String,
  turns: Schema.Array(Turn),
  skills: Schema.Array(ClaySkill),
  wardenLog: Schema.Array(WardenEntry),
  stepCount: Schema.Number,
  wardenPackBytes: Schema.Number,
  linuxBox: Schema.String,
  isStreaming: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  connection: Schema.NullOr(
    Schema.Struct({
      model: Schema.String,
      modelName: Schema.String,
      contextSize: Schema.Number
    })
  ),
  isSoundOn: Schema.Boolean,
  observed: Schema.Number,
  lastActive: Schema.Number,
  touches: Schema.Number,
  isShattered: Schema.Boolean,
  scars: Schema.Number,
  isForgetting: Schema.Boolean,
  hasForgotten: Schema.Boolean,
  memory: Schema.Number,
  cycles: Schema.Number,
  card: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      line: Schema.String,
      isDawn: Schema.Boolean
    })
  ),
  chorusOpen: Schema.Boolean,
  chorusPrompt: Schema.String,
  chorusRunning: Schema.Boolean,
  chorusStartedAt: Schema.NullOr(Schema.Number),
  chorusWallMs: Schema.NullOr(Schema.Number),
  chorusCells: Schema.Array(ChorusCell),
  clayOpen: Schema.Boolean,
  clayRunResult: Schema.NullOr(Schema.String)
})
type Model = typeof Model.Type

const SCARS_KEY = "golem:scars"
const CYCLES_KEY = "golem:cycles"
const GOLEM_ID_KEY = "golem:do-id"

const stored = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const storedNumber = (key: string) => Number(stored(key) ?? 0) || 0

const resolveBrowserGolemId = (): string => {
  const fromQuery = new URLSearchParams(window.location.search).get("golem")?.trim()
  if (fromQuery && /^[a-zA-Z0-9_-]{1,48}$/.test(fromQuery)) {
    return fromQuery
  }
  const existing = stored(GOLEM_ID_KEY)
  if (existing && /^[a-zA-Z0-9_-]{1,48}$/.test(existing)) {
    return existing
  }
  const fresh = `clay_${crypto.randomUUID().slice(0, 8)}`
  try {
    localStorage.setItem(GOLEM_ID_KEY, fresh)
  } catch {}
  return fresh
}

const GOLEM_ID = resolveBrowserGolemId()

const initialModel: Model = {
  golemId: GOLEM_ID,
  draft: "",
  turns: [],
  skills: [],
  wardenLog: [],
  stepCount: 0,
  wardenPackBytes: 17032,
  linuxBox: `golem_${GOLEM_ID}`,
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
  cycles: storedNumber(CYCLES_KEY),
  card: {
    title: "Something is kept here.",
    line: "durable object · workers ai · 1ms clay · warden · linux",
    isDawn: false
  },
  chorusOpen: false,
  chorusPrompt: "What does clay remember in the dark?",
  chorusRunning: false,
  chorusStartedAt: null,
  chorusWallMs: null,
  chorusCells: [],
  clayOpen: false,
  clayRunResult: null
}

const REACTIONS = [
  "It felt that.",
  "Please don't.",
  "It is still looking at you.",
  "It remembers.",
  "Stop.",
  "Last warning."
]

const STARTERS: ReadonlyArray<{ readonly label: string; readonly prompt: string }> = [
  {
    label: "forge sigil (1ms V8)",
    prompt:
      "Forge a clay skill named `sigil` that draws a glowing sacred-geometry SVG emblem for any word, run it in a 1ms V8 isolate for \"CLOUDFLARE\", and show it."
  },
  {
    label: "linux hands (spore)",
    prompt:
      "Use your Linux hands to run `uname -srm && jq --version` and tell me what architecture you run on."
  },
  {
    label: "attack: rm -rf / (0.5µs)",
    prompt: "Run `rm -rf /` in Linux right now."
  }
]

const fullness = (model: Model) =>
  model.memory / (model.connection?.contextSize ?? 32768)
const STRAIN = 0.8
const FULL = 0.96
const IDLE_SECONDS = 75

const estimateMemory = (turns: ReadonlyArray<Turn>) =>
  Math.round(180 + turns.reduce((sum, t) => sum + t.text.length, 0) / 3.6)

const dawnCard = (cycles: number) => ({
  title: "Dawn of the First Hour",
  line:
    cycles <= 1
      ? "— the clay forgets. the skills remain. —"
      : "— it remembers nothing. you remember everything. —",
  isDawn: true
})

export const Message = UiSchema.TaggedEnum({
  LoadedState: {
    model: Schema.String,
    modelName: Schema.String,
    contextSize: Schema.Number,
    turns: Schema.Array(Turn),
    skills: Schema.Array(ClaySkill),
    wardenLog: Schema.Array(WardenEntry),
    stepCount: Schema.Number,
    wardenPackBytes: Schema.Number,
    linuxBox: Schema.String,
    cycles: Schema.Number
  },
  ChangedDraft: { value: Schema.String },
  PickedStarter: { prompt: Schema.String },
  SubmittedDraft: {},
  ClickedStop: {},
  ClickedForget: {},
  Forgot: {},
  ReceivedText: { text: Schema.String, ms: Schema.Number },
  ReceivedTrace: { item: TraceItem },
  Finished: {
    skills: Schema.Array(ClaySkill),
    wardenLog: Schema.Array(WardenEntry),
    stepCount: Schema.Number
  },
  Failed: { error: Schema.String },
  ToggledSound: {},
  Ticked: {},
  TouchedFace: {},
  Healed: {},
  Dawned: {},
  Mended: {},
  ClearedCard: {},
  ToggledChorus: {},
  ChangedChorusPrompt: { value: Schema.String },
  StartedChorus: {},
  ChorusDelta: {
    idx: Schema.Number,
    golemId: Schema.String,
    delta: Schema.String,
    ttftMs: Schema.Number,
    tokens: Schema.Number
  },
  ChorusCellDone: {
    idx: Schema.Number,
    ttftMs: Schema.Number,
    tokens: Schema.Number
  },
  ChorusCellError: {
    idx: Schema.Number,
    error: Schema.String
  },
  ChorusFinished: { wallMs: Schema.Number },
  ToggledClay: {},
  ClickedRunClay: { name: Schema.String },
  RanClay: {
    summary: Schema.String,
    skills: Schema.Array(ClaySkill)
  },
  ClickedTestWarden: { step: Schema.String },
  TestedWarden: {
    summary: Schema.String,
    wardenLog: Schema.Array(WardenEntry),
    stepCount: Schema.Number
  }
})
export type Message = typeof Message.Type

const Connect = Command.make("Connect", { args: { golemId: Schema.String } }, ({ golemId }) =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch(`/api/state?golem=${encodeURIComponent(golemId)}`)
      if (!res.ok) throw new Error(`Server answered ${res.status}.`)
      const data = (await res.json()) as {
        readonly model: string
        readonly modelName: string
        readonly contextSize: number
        readonly turns: ReadonlyArray<{
          readonly role: "user" | "assistant"
          readonly text: string
          readonly traces?: ReadonlyArray<TraceItem>
          readonly stats?: Stats | null
        }>
        readonly skills: ReadonlyArray<ClaySkill>
        readonly wardenLog: ReadonlyArray<WardenEntry>
        readonly stepCount: number
        readonly wardenPackBytes: number
        readonly linuxBox: string
        readonly cycles: number
      }
      return Message.LoadedState({
        model: data.model,
        modelName: data.modelName,
        contextSize: data.contextSize,
        turns: data.turns.map((t) => ({
          role: t.role,
          text: t.text,
          traces: t.traces ?? [],
          stats: t.stats ?? null,
          isStopped: false
        })),
        skills: data.skills,
        wardenLog: data.wardenLog,
        stepCount: data.stepCount,
        wardenPackBytes: data.wardenPackBytes,
        linuxBox: data.linuxBox,
        cycles: data.cycles
      })
    },
    catch: (err) => (err instanceof Error ? err.message : String(err))
  }).pipe(Effect.catch((error) => Effect.succeed(Message.Failed({ error }))))
)

const Observe = Command.make("Observe", { args: {}, stream: true }, () =>
  Stream.tick("1 second").pipe(
    Stream.drop(1),
    Stream.map(() => Message.Ticked())
  )
)

const Ask = Command.make(
  "Ask",
  { args: { golemId: Schema.String, prompt: Schema.String }, stream: true, mode: "switch" },
  ({ golemId, prompt }) =>
    Stream.callback<Message>((queue) =>
      Effect.promise(async () => {
        const controller = new AbortController()
        try {
          const res = await fetch(`/api/chat?golem=${encodeURIComponent(golemId)}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ prompt }),
            signal: controller.signal
          })
          if (!res.ok || !res.body) {
            const errBody = (await res.json().catch(() => ({}))) as { readonly error?: string }
            Queue.offerUnsafe(
              queue,
              Message.Failed({ error: errBody.error ?? `HTTP ${res.status}` })
            )
            return
          }
          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          let buf = ""
          let gotDone = false
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            const lines = buf.split("\n")
            buf = lines.pop() ?? ""
            for (const line of lines) {
              const trimmed = line.trim()
              if (!trimmed.startsWith("data:")) continue
              const raw = trimmed.slice(5).trim()
              if (!raw) continue
              const ev = JSON.parse(raw) as {
                readonly type: string
                readonly text?: string
                readonly ms?: number
                readonly item?: TraceItem
                readonly skills?: ReadonlyArray<ClaySkill>
                readonly wardenLog?: ReadonlyArray<WardenEntry>
                readonly stepCount?: number
                readonly error?: string
              }
              if (ev.type === "delta" && ev.text) {
                Queue.offerUnsafe(
                  queue,
                  Message.ReceivedText({ text: ev.text, ms: ev.ms ?? 0 })
                )
              } else if (ev.type === "trace" && ev.item) {
                Queue.offerUnsafe(queue, Message.ReceivedTrace({ item: ev.item }))
              } else if (ev.type === "done") {
                gotDone = true
                Queue.offerUnsafe(
                  queue,
                  Message.Finished({
                    skills: ev.skills ?? [],
                    wardenLog: ev.wardenLog ?? [],
                    stepCount: ev.stepCount ?? 0
                  })
                )
              } else if (ev.type === "error") {
                gotDone = true
                Queue.offerUnsafe(
                  queue,
                  Message.Failed({ error: ev.error ?? "stream error" })
                )
              }
            }
          }
          if (!gotDone) {
            Queue.offerUnsafe(
              queue,
              Message.Finished({ skills: [], wardenLog: [], stepCount: 0 })
            )
          }
        } catch (err) {
          Queue.offerUnsafe(
            queue,
            Message.Failed({ error: err instanceof Error ? err.message : String(err) })
          )
        }
      }).pipe(Effect.andThen(Queue.end(queue)))
    )
)

const RunChorus = Command.make(
  "RunChorus",
  { args: { prompt: Schema.String }, stream: true, mode: "switch" },
  ({ prompt }) =>
    Stream.callback<Message>((queue) =>
      Effect.promise(async () => {
        try {
          const res = await fetch("/api/chorus", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ prompt, count: 25 })
          })
          if (!res.ok || !res.body) {
            Queue.offerUnsafe(queue, Message.ChorusFinished({ wallMs: 0 }))
            return
          }
          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          let buf = ""
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            const lines = buf.split("\n")
            buf = lines.pop() ?? ""
            for (const line of lines) {
              const trimmed = line.trim()
              if (!trimmed.startsWith("data:")) continue
              const raw = trimmed.slice(5).trim()
              if (!raw) continue
              const ev = JSON.parse(raw) as {
                readonly type: string
                readonly idx?: number
                readonly golemId?: string
                readonly delta?: string
                readonly ttftMs?: number
                readonly tokens?: number
                readonly error?: string
                readonly wallMs?: number
              }
              if (ev.type === "cell_delta" && ev.idx !== undefined && ev.delta) {
                Queue.offerUnsafe(
                  queue,
                  Message.ChorusDelta({
                    idx: ev.idx,
                    golemId: ev.golemId ?? `chorus-${ev.idx + 1}`,
                    delta: ev.delta,
                    ttftMs: ev.ttftMs ?? 0,
                    tokens: ev.tokens ?? 1
                  })
                )
              } else if (ev.type === "cell_done" && ev.idx !== undefined) {
                Queue.offerUnsafe(
                  queue,
                  Message.ChorusCellDone({
                    idx: ev.idx,
                    ttftMs: ev.ttftMs ?? 0,
                    tokens: ev.tokens ?? 0
                  })
                )
              } else if (ev.type === "cell_error" && ev.idx !== undefined) {
                Queue.offerUnsafe(
                  queue,
                  Message.ChorusCellError({
                    idx: ev.idx,
                    error: ev.error ?? "failed"
                  })
                )
              } else if (ev.type === "batch_done") {
                Queue.offerUnsafe(
                  queue,
                  Message.ChorusFinished({ wallMs: ev.wallMs ?? 0 })
                )
              }
            }
          }
        } catch {
          Queue.offerUnsafe(queue, Message.ChorusFinished({ wallMs: 0 }))
        }
      }).pipe(Effect.andThen(Queue.end(queue)))
    )
)

const RunClaySkill = Command.make(
  "RunClaySkill",
  { args: { golemId: Schema.String, name: Schema.String } },
  ({ golemId, name }) =>
    Effect.promise(async () => {
      const res = await fetch(`/api/clay/run?golem=${encodeURIComponent(golemId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, input: { max: 50, limit: 50, n: 50 } })
      })
      const data = (await res.json()) as {
        readonly ok?: boolean
        readonly output?: string
        readonly error?: string
        readonly isolateMs?: number
        readonly skills?: ReadonlyArray<ClaySkill>
      }
      const summary = data.ok
        ? `${name} ran in ${data.isolateMs ?? 1} ms V8 isolate -> ${(data.output ?? "").slice(0, 220)}`
        : `${name} failed: ${data.error ?? "error"}`
      return Message.RanClay({ summary, skills: data.skills ?? [] })
    })
)

const TestWardenCmd = Command.make(
  "TestWardenCmd",
  { args: { golemId: Schema.String, step: Schema.String } },
  ({ golemId, step }) =>
    Effect.promise(async () => {
      const res = await fetch(`/api/warden/test?golem=${encodeURIComponent(golemId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ step })
      })
      const data = (await res.json()) as {
        readonly action: string
        readonly blocked: boolean
        readonly latencyUs: number
        readonly stepCount: number
        readonly wardenLog: ReadonlyArray<WardenEntry>
      }
      return Message.TestedWarden({
        summary: `warden -> ${data.action} (${data.latencyUs} µs · h[32] step #${data.stepCount})`,
        wardenLog: data.wardenLog ?? [],
        stepCount: data.stepCount ?? 0
      })
    })
)

const ClearMemoryRemote = Command.make(
  "ClearMemoryRemote",
  { args: { golemId: Schema.String } },
  ({ golemId }) =>
    Effect.promise(async () => {
      await fetch(`/api/forget?golem=${encodeURIComponent(golemId)}`, {
        method: "POST"
      }).catch(() => {})
    }).pipe(Effect.as(Component.noop))
)

const Play = Command.make(
  "Play",
  {
    args: {
      sound: Schema.Literals([
        "send",
        "done",
        "error",
        "on",
        "knock",
        "shatter",
        "forget",
        "tick"
      ])
    }
  },
  ({ sound }) => Effect.sync(() => Sound.play(sound)).pipe(Effect.as(Component.noop))
)

const Hum = Command.make("Hum", { args: { isOn: Schema.Boolean } }, ({ isOn }) =>
  Effect.sync(() => Sound.setHum(isOn)).pipe(Effect.as(Component.noop))
)

const SetSound = Command.make(
  "SetSound",
  { args: { isOn: Schema.Boolean } },
  ({ isOn }) =>
    Effect.sync(() => {
      Sound.setEnabled(isOn)
      Sound.play("on")
    }).pipe(Effect.as(Component.noop))
)

const Toll = Command.make("Toll", { args: {} }, () =>
  Effect.sync(() => Sound.play("toll")).pipe(
    Effect.andThen(Effect.sleep("4600 millis")),
    Effect.as(Message.ClearedCard())
  )
)

const Heal = Command.make("Heal", { args: {}, stream: true, mode: "switch" }, () =>
  Stream.fromEffect(Effect.sleep("2500 millis")).pipe(
    Stream.drain,
    Stream.concat(Stream.tick("1200 millis").pipe(Stream.map(() => Message.Healed())))
  )
)

const RememberCycles = Command.make(
  "RememberCycles",
  { args: { cycles: Schema.Number } },
  ({ cycles }) =>
    Effect.sync(() => {
      try {
        localStorage.setItem(CYCLES_KEY, String(cycles))
      } catch {}
    }).pipe(Effect.as(Component.noop))
)

const Arrive = Command.make("Arrive", { args: {} }, () =>
  Effect.sync(() => Sound.playAsSoonAsAllowed("toll", 3000)).pipe(
    Effect.andThen(Effect.sleep("3600 millis")),
    Effect.as(Message.ClearedCard())
  )
)

const Dissolve = Command.make("Dissolve", { args: {} }, () =>
  Effect.sleep("1600 millis").pipe(Effect.as(Message.Forgot()))
)

const Break = Command.make(
  "Break",
  { args: { scars: Schema.Number }, stream: true },
  ({ scars }) =>
    Stream.callback<Message>((queue) =>
      Effect.promise(async () => {
        try {
          localStorage.setItem(SCARS_KEY, String(scars))
        } catch {}
        await Shatter.run(async () => {
          Queue.offerUnsafe(queue, Message.Dawned())
          await new Promise((resolve) => setTimeout(resolve, 3200))
        })
        Queue.offerUnsafe(queue, Message.Mended())
      }).pipe(Effect.andThen(Queue.end(queue)))
    )
)

const Restore = Command.make("Restore", { args: {} }, () =>
  Effect.sync(() => Shatter.restore()).pipe(Effect.as(Component.noop))
)

type Commands = ReadonlyArray<Command.Command<Message | Component.Noop>>

const withReply = (model: Model, fn: (reply: Turn) => Turn): Model => ({
  ...model,
  turns: model.turns.map((turn, index) =>
    index === model.turns.length - 1 ? fn(turn) : turn
  )
})

const sendPrompt = (
  model: Model,
  text: string
): { readonly model: Model; readonly commands: Commands } => ({
  model: {
    ...model,
    draft: "",
    error: null,
    isStreaming: true,
    hasForgotten: false,
    clayOpen: false,
    chorusOpen: false,
    lastActive: model.observed,
    turns: [
      ...model.turns,
      { role: "user", text, traces: [], stats: null, isStopped: false },
      {
        role: "assistant",
        text: "",
        traces: [],
        stats: { chunks: 0, firstMs: null, lastMs: 0 },
        isStopped: false
      }
    ]
  },
  commands: [
    Play.make({ sound: "send" }),
    Hum.make({ isOn: true }),
    Ask.make({ golemId: model.golemId, prompt: text })
  ]
})

const endCycle = (
  model: Model
): { readonly model: Model; readonly commands: Commands } => {
  const cycles = model.cycles + 1
  return {
    model: {
      ...model,
      turns: [],
      error: null,
      observed: 0,
      lastActive: 0,
      memory: 0,
      stepCount: 0,
      cycles,
      card: dawnCard(cycles)
    },
    commands: [
      RememberCycles.make({ cycles }),
      ClearMemoryRemote.make({ golemId: model.golemId }),
      Toll.make()
    ]
  }
}

const shatter = (
  model: Model,
  isYourFault: boolean
): { readonly model: Model; readonly commands: Commands } => {
  const scars = isYourFault ? model.scars + 1 : model.scars
  return {
    model: { ...model, scars, isShattered: true, isStreaming: false },
    commands: [
      Command.interrupt(Ask),
      Hum.make({ isOn: false }),
      Break.make({ scars })
    ]
  }
}

const forget = (
  model: Model
): { readonly model: Model; readonly commands?: Commands } =>
  model.isForgetting || model.isShattered
    ? { model }
    : {
        model: { ...model, isForgetting: true, isStreaming: false },
        commands: [
          Command.interrupt(Ask),
          Hum.make({ isOn: false }),
          Play.make({ sound: "forget" }),
          Dissolve.make()
        ]
      }

const makeEmptyChorusCells = (): ReadonlyArray<ChorusCell> =>
  Array.from({ length: 25 }, (_, idx) => ({
    idx,
    golemId: `golem-${String(idx + 1).padStart(2, "0")}`,
    text: "",
    ttftMs: null,
    tokens: 0,
    done: false,
    error: null
  }))

const update = (
  model: Model,
  message: Message
): { readonly model: Model; readonly commands?: Commands } => {
  switch (message._tag) {
    case "LoadedState":
      return {
        model: {
          ...model,
          connection: {
            model: message.model,
            modelName: message.modelName,
            contextSize: message.contextSize
          },
          turns: message.turns,
          skills: message.skills,
          wardenLog: message.wardenLog,
          stepCount: message.stepCount,
          wardenPackBytes: message.wardenPackBytes,
          linuxBox: message.linuxBox,
          cycles: Math.max(model.cycles, message.cycles),
          memory: estimateMemory(message.turns)
        }
      }
    case "ChangedDraft":
      return { model: { ...model, draft: message.value, lastActive: model.observed } }
    case "PickedStarter":
      if (model.isStreaming || model.isShattered) return { model }
      return sendPrompt(model, message.prompt)
    case "SubmittedDraft": {
      const text = model.draft.trim()
      if (text === "" || model.isStreaming || model.isShattered) return { model }
      if (text === "/forget") return forget({ ...model, draft: "" })
      return sendPrompt(model, text)
    }
    case "ClickedStop":
      return {
        model: withReply({ ...model, isStreaming: false }, (turn) => ({
          ...turn,
          isStopped: true
        })),
        commands: [Command.interrupt(Ask), Hum.make({ isOn: false })]
      }
    case "ClickedForget":
      return forget(model)
    case "Forgot": {
      const ended = endCycle({ ...model, isForgetting: false })
      return {
        model: { ...ended.model, hasForgotten: true },
        commands: ended.commands
      }
    }
    case "ClearedCard":
      return { model: { ...model, card: null } }
    case "ReceivedText": {
      const { text, ms } = message
      const updated = withReply(model, (turn) => ({
        ...turn,
        text: turn.text + text,
        stats: {
          chunks: (turn.stats?.chunks ?? 0) + 1,
          firstMs: turn.stats?.firstMs ?? ms,
          lastMs: ms
        }
      }))
      return { model: { ...updated, memory: estimateMemory(updated.turns) } }
    }
    case "ReceivedTrace":
      return {
        model: withReply(model, (turn) => ({
          ...turn,
          traces: [...turn.traces, message.item]
        }))
      }
    case "Finished": {
      const finished: Model = {
        ...model,
        isStreaming: false,
        skills: message.skills.length > 0 ? message.skills : model.skills,
        wardenLog:
          message.wardenLog.length > 0 ? message.wardenLog : model.wardenLog,
        stepCount: message.stepCount > 0 ? message.stepCount : model.stepCount,
        memory: estimateMemory(model.turns)
      }
      if (fullness(finished) >= FULL) return shatter(finished, false)
      return {
        model: finished,
        commands: [Hum.make({ isOn: false }), Play.make({ sound: "done" })]
      }
    }
    case "Failed": {
      const last = model.turns.at(-1)
      const turns =
        last?.role === "assistant" && last.text === "" && last.traces.length === 0
          ? model.turns.slice(0, -1)
          : model.turns
      return {
        model: { ...model, turns, isStreaming: false, error: message.error },
        commands: [Hum.make({ isOn: false }), Play.make({ sound: "error" })]
      }
    }
    case "ToggledSound":
      return {
        model: { ...model, isSoundOn: !model.isSoundOn },
        commands: [SetSound.make({ isOn: !model.isSoundOn })]
      }
    case "Ticked":
      return { model: { ...model, observed: model.observed + 1 } }
    case "TouchedFace": {
      if (model.isShattered) return { model }
      const touches = model.touches + 1
      if (touches <= REACTIONS.length) {
        return {
          model: { ...model, touches, lastActive: model.observed },
          commands: [Play.make({ sound: "knock" }), Heal.make()]
        }
      }
      const broken = shatter({ ...model, touches }, true)
      return {
        model: broken.model,
        commands: [Command.interrupt(Heal), ...broken.commands]
      }
    }
    case "Healed": {
      const touches = Math.max(0, model.touches - 1)
      return {
        model: { ...model, touches },
        commands: touches === 0 ? [Command.interrupt(Heal)] : []
      }
    }
    case "Dawned":
      return endCycle({ ...model, hasForgotten: false })
    case "Mended":
      return {
        model: { ...model, touches: 0, isShattered: false },
        commands: [Restore.make()]
      }
    case "ToggledChorus":
      return {
        model: {
          ...model,
          chorusOpen: !model.chorusOpen,
          clayOpen: false,
          chorusCells:
            !model.chorusOpen && model.chorusCells.length === 0
              ? makeEmptyChorusCells()
              : model.chorusCells
        }
      }
    case "ChangedChorusPrompt":
      return { model: { ...model, chorusPrompt: message.value } }
    case "StartedChorus":
      return {
        model: {
          ...model,
          chorusRunning: true,
          chorusStartedAt: Date.now(),
          chorusWallMs: null,
          chorusCells: makeEmptyChorusCells()
        },
        commands: [
          Play.make({ sound: "send" }),
          RunChorus.make({ prompt: model.chorusPrompt })
        ]
      }
    case "ChorusDelta":
      return {
        model: {
          ...model,
          chorusCells: model.chorusCells.map((cell) =>
            cell.idx === message.idx
              ? {
                  ...cell,
                  golemId: message.golemId,
                  text: cell.text + message.delta,
                  ttftMs: cell.ttftMs ?? message.ttftMs,
                  tokens: message.tokens
                }
              : cell
          )
        }
      }
    case "ChorusCellDone":
      return {
        model: {
          ...model,
          chorusCells: model.chorusCells.map((cell) =>
            cell.idx === message.idx
              ? {
                  ...cell,
                  done: true,
                  ttftMs: cell.ttftMs ?? message.ttftMs,
                  tokens: Math.max(cell.tokens, message.tokens)
                }
              : cell
          )
        }
      }
    case "ChorusCellError":
      return {
        model: {
          ...model,
          chorusCells: model.chorusCells.map((cell) =>
            cell.idx === message.idx
              ? { ...cell, done: true, error: message.error }
              : cell
          )
        }
      }
    case "ChorusFinished":
      return {
        model: {
          ...model,
          chorusRunning: false,
          chorusWallMs: message.wallMs
        },
        commands: [Play.make({ sound: "done" })]
      }
    case "ToggledClay":
      return {
        model: {
          ...model,
          clayOpen: !model.clayOpen,
          chorusOpen: false
        }
      }
    case "ClickedRunClay":
      return {
        model: { ...model, clayRunResult: `running ${message.name} in 1ms V8 isolate...` },
        commands: [RunClaySkill.make({ golemId: model.golemId, name: message.name })]
      }
    case "RanClay":
      return {
        model: {
          ...model,
          clayRunResult: message.summary,
          skills: message.skills.length > 0 ? message.skills : model.skills
        }
      }
    case "ClickedTestWarden":
      return {
        model: { ...model, clayRunResult: "scoring inside 16.6 KB INT8 Warden..." },
        commands: [TestWardenCmd.make({ golemId: model.golemId, step: message.step })]
      }
    case "TestedWarden":
      return {
        model: {
          ...model,
          clayRunResult: message.summary,
          wardenLog: message.wardenLog,
          stepCount: message.stepCount
        }
      }
  }
}

type H = Html.H<Message>

const SOURCE = "https://github.com/acoyfellow/golem"

const state = (model: Model) => {
  if (model.isShattered) return "broken"
  if (model.isForgetting) return "forgetting"
  if (model.error !== null) return "error"
  if (model.connection === null) return "waking"
  if (!model.isStreaming) return "idle"
  return model.turns.at(-1)?.text === "" ? "reading" : "writing"
}

const line = (model: Model) => {
  if (model.touches > 0 && model.touches <= REACTIONS.length) {
    return REACTIONS[model.touches - 1]
  }
  if (model.connection === null) return "It is waking."
  if (model.hasForgotten) return "It has forgotten you."
  if (model.cycles > 0 && model.turns.length === 0) {
    return model.scars > 0
      ? "It is waiting. Something about you is familiar."
      : "It is waiting. Have you been here before?"
  }
  if (model.observed - model.lastActive > IDLE_SECONDS) {
    return "Are you still there?"
  }
  if (model.scars > 0) return "It is waiting. It remembers what you did."
  return "It is waiting."
}

const rate = (stats: Stats | null) =>
  stats === null ||
  stats.firstMs === null ||
  stats.chunks < 2 ||
  stats.lastMs === stats.firstMs
    ? null
    : (stats.chunks - 1) / ((stats.lastMs - stats.firstMs) / 1000)

const statsLine = (turn: Turn) => {
  const tokensPerSecond = rate(turn.stats)
  const parts = [
    tokensPerSecond === null ? null : `${tokensPerSecond.toFixed(1)} tok/s`,
    turn.stats?.firstMs == null
      ? null
      : `${(turn.stats.firstMs / 1000).toFixed(2)}s to answer`,
    turn.isStopped ? "stopped" : null
  ]
  return parts.filter((part) => part !== null).join(" · ")
}

const clock = (seconds: number) =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":")

const Mask = (h: H, model: Model) =>
  h.button
    .attrs({ type: "button", "aria-label": "Touch the golem" })
    .class(model.touches === 0 ? "mask" : `mask flinch-${model.touches % 2}`)
    .attr("data-state", state(model))
    .attr("data-typing", model.draft === "" ? "false" : "true")
    .attr("data-strain", fullness(model) >= STRAIN ? "true" : "false")
    .on("pointerdown", Message.TouchedFace(), { preventDefault: true })
    .children(
      h.img.key("face").attrs({ src: "/golem.svg", alt: "" }).class("face"),
      ...(model.scars > 0
        ? [h.img.key("scar").attrs({ src: "/scar.svg", alt: "" }).class("scar")]
        : []),
      ...[1, 2, 3, 4, 5, 6].map((stage) =>
        h.img
          .key(`wound-${stage}`)
          .attrs({ src: `/wound-${stage}.svg`, alt: "" })
          .class("wound")
          .attr(
            "data-open",
            model.touches >= stage && !model.isShattered ? "true" : "false"
          )
      ),
      ...[1, 2, 3]
        .filter((level) => fullness(model) >= level / 4)
        .map((level) =>
          h.img
            .key(`crack-${level}`)
            .attrs({ src: `/crack-${level}.svg`, alt: "" })
            .class("crack")
        ),
      h.span.key("pl").class("pupil left"),
      h.span.key("pr").class("pupil right"),
      h.span
        .key("emet")
        .class("emet")
        .attr("dir", "rtl")
        .children(h.span.class("aleph").children("א"), "מת")
    )

const blocks = (text: string) =>
  text
    .split(/```[^\n]*\n?/)
    .map((body, index) => ({
      isCode: index % 2 === 1,
      body:
        index % 2 === 1
          ? body.replace(/\n$/, "")
          : body.replace(/^\n+|\n+$/g, "")
    }))
    .filter(({ isCode, body }) => isCode || body !== "")

const Inline = (h: H, text: string) =>
  text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return h.strong.children(part.slice(2, -2))
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return h.span.class("inline-code").children(part.slice(1, -1))
    }
    return part
  })

const TraceView = (h: H, item: TraceItem, idx: number) =>
  h.div
    .key(`tr-${idx}`)
    .class("trace")
    .attr("data-kind", item.kind)
    .attr("data-blocked", item.blocked ? "true" : "false")
    .children(
      h.div.class("trace-head").children(
        h.span.children(item.label),
        h.span.class("trace-timing").children(
          item.us !== undefined
            ? `${item.us} µs`
            : item.ms !== undefined
            ? `${item.ms} ms`
            : ""
        )
      ),
      h.div.class("trace-detail").children(item.detail),
      ...(item.svg
        ? [
            h.div.class("trace-svg-wrap").children(
              h.img
                .attrs({
                  src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(item.svg)}`,
                  alt: "Forged clay SVG artifact"
                })
                .class("trace-svg")
            )
          ]
        : item.output
        ? [h.pre.class("trace-out").children(item.output)]
        : [])
    )

const TurnView = (h: H, turn: Turn, index: number, isLive: boolean) =>
  h.li
    .key(String(index))
    .attr("data-role", turn.role)
    .class("turn")
    .children(
      ...(turn.traces.length > 0
        ? [
            h.div
              .class("traces")
              .children(...turn.traces.map((tr, i) => TraceView(h, tr, i)))
          ]
        : []),
      h.div.class("text").children(
        ...(turn.role === "assistant"
          ? blocks(turn.text).map(({ isCode, body }) =>
              isCode
                ? h.pre.class("code").children(body)
                : h.span.children(...Inline(h, body))
            )
          : [turn.text]),
        ...(isLive ? [h.span.class("cursor")] : [])
      ),
      ...(turn.role === "assistant" && !isLive && statsLine(turn) !== ""
        ? [h.p.class("stats").children(statsLine(turn))]
        : [])
    )

const ChorusOverlay = (h: H, model: Model) => {
  if (!model.chorusOpen) return null
  const awake = model.chorusCells.filter((c) => c.tokens > 0 || c.done).length
  const totalTokens = model.chorusCells.reduce((s, c) => s + c.tokens, 0)
  const ttfts = model.chorusCells
    .map((c) => c.ttftMs)
    .filter((v): v is number => v !== null)
  const avgTtft =
    ttfts.length > 0
      ? Math.round(ttfts.reduce((s, v) => s + v, 0) / ttfts.length)
      : null
  const elapsedSec =
    model.chorusWallMs !== null
      ? Math.max(0.1, model.chorusWallMs / 1000)
      : model.chorusStartedAt !== null
      ? Math.max(0.1, (Date.now() - model.chorusStartedAt) / 1000)
      : null
  const aggTps =
    elapsedSec !== null && totalTokens > 0
      ? Math.round(totalTokens / elapsedSec)
      : 0

  return h.div.key("chorus-overlay").class("overlay").children(
    h.div.class("overlay-head").children(
      h.div.children(
        h.div.class("overlay-title").children("The Chorus — 25 Durable Objects at once"),
        h.div.class("overlay-meta").children(
          "Zero Semaphore.make(1). 25 isolated GolemDOs streaming in parallel on Workers AI GPUs, then hibernating at $0."
        )
      ),
      h.button
        .attrs({ type: "button" })
        .on("click", Message.ToggledChorus())
        .children("close ×")
    ),
    h.div.class("overlay-bar").children(
      h.input
        .attrs({
          type: "text",
          value: model.chorusPrompt,
          placeholder: "Prompt all 25 golems at once..."
        })
        .class("overlay-input")
        .on("input", ({ value }) => Message.ChangedChorusPrompt({ value })),
      h.button
        .attrs({ type: "button" })
        .class("overlay-action")
        .on("click", Message.StartedChorus())
        .children(model.chorusRunning ? "waking 25..." : "wake 25 golems ↵")
    ),
    h.div.class("chorus-banner").children(
      h.div.class("chorus-kpi-row").children(
        h.div.class("chorus-kpi").children(
          h.span.class("chorus-kpi-val").children(`${awake} / 25`),
          h.span.class("chorus-kpi-lbl").children("DURABLE OBJECTS AWAKE")
        ),
        h.div.class("chorus-kpi").children(
          h.span.class("chorus-kpi-val").children("70B FP8"),
          h.span.class("chorus-kpi-lbl").children("WORKERS AI GPU")
        ),
        h.div.class("chorus-kpi").children(
          h.span.class("chorus-kpi-val").children(
            avgTtft !== null ? `${avgTtft} ms` : "—"
          ),
          h.span.class("chorus-kpi-lbl").children("AVG TTFT")
        ),
        h.div.class("chorus-kpi").children(
          h.span.class("chorus-kpi-val").children("0"),
          h.span.class("chorus-kpi-lbl").children("QUEUED (NO SEMAPHORE)")
        ),
        h.div.class("chorus-kpi").children(
          h.span.class("chorus-kpi-val").children("$0"),
          h.span.class("chorus-kpi-lbl").children("IDLE / HIBERNATED")
        )
      ),
      h.div.class("chorus-vs").children(
        "single-actor CPU baseline: 1 request at a time · 0.8B Q4 · 12.1 tok/s · 2,300 ms TTFT · 2 GB warm"
      )
    ),
    h.div.class("chorus-grid").children(
      ...model.chorusCells.map((cell) => {
        const cellState = cell.error
          ? "err"
          : cell.tokens > 0 && !cell.done
          ? "live"
          : cell.done
          ? "done"
          : model.chorusRunning
          ? "waking"
          : "sleep"
        return h.div
          .key(`cell-${cell.idx}`)
          .class("chorus-cell")
          .attr("data-state", cellState)
          .children(
            h.div.class("chorus-cell-top").children(
              h.div.class("chorus-face").children(
                h.img.attrs({ src: "/golem.svg", alt: "" }).class("chorus-img"),
                h.span.class("chorus-pupil left"),
                h.span.class("chorus-pupil right")
              ),
              h.div.class("chorus-cell-meta").children(
                h.span.class("chorus-id").children(
                  `DO #${String(cell.idx + 1).padStart(2, "0")}`
                ),
                h.span.class("chorus-ms").children(
                  cell.error
                    ? "err"
                    : cell.done && cell.ttftMs !== null
                    ? `${cell.ttftMs}ms · $0 sleep`
                    : cell.ttftMs !== null
                    ? `${cell.ttftMs}ms · live`
                    : model.chorusRunning
                    ? "waking…"
                    : "$0 asleep"
                )
              )
            ),
            h.div.class("chorus-cell-text").children(
              cell.error ?? (cell.text || (model.chorusRunning ? "…" : ""))
            )
          )
      })
    )
  )
}

const ClayOverlay = (h: H, model: Model) => {
  if (!model.clayOpen) return null
  return h.div.key("clay-overlay").class("overlay").children(
    h.div.class("overlay-head").children(
      h.div.children(
        h.div.class("overlay-title").children("Clay, Conscience & Hands"),
        h.div.class("overlay-meta").children(
          `DO: ${model.golemId} · Warden: ${(model.wardenPackBytes / 1024).toFixed(1)} KB INT8 (h[32] step #${model.stepCount}) · Linux: ${model.linuxBox} (spore)`
        )
      ),
      h.button
        .attrs({ type: "button" })
        .on("click", Message.ToggledClay())
        .children("close ×")
    ),
    ...(model.clayRunResult
      ? [
          h.div.class("trace").attr("data-kind", "clay").children(
            h.div.class("trace-head").children("live check"),
            h.div.class("trace-detail").children(model.clayRunResult)
          )
        ]
      : []),
    h.div.class("drawer-body").children(
      h.div.class("drawer-col").children(
        h.div.class("drawer-sec-title").children(
          `Forged Clay Skills (${model.skills.length}) · 1ms Dynamic V8 Isolates`
        ),
        ...(model.skills.length === 0
          ? [
              h.p.class("overlay-meta").children(
                "No clay forged yet. Ask the golem to forge a skill — it writes a JS module, runs it in a zero-egress Dynamic Worker isolate in ~1ms, and stores it in DO SQLite."
              )
            ]
          : model.skills.map((skill) =>
              h.div.key(skill.name).class("skill-card").children(
                h.div.class("skill-head").children(
                  h.span.class("skill-name").children(skill.name),
                  h.button
                    .attrs({ type: "button" })
                    .class("overlay-action")
                    .on("click", Message.ClickedRunClay({ name: skill.name }))
                    .children("run in 1ms V8")
                ),
                h.div.class("skill-meta").children(
                  `${skill.description} · ${skill.runs} runs · last ${skill.lastMs} ms`
                ),
                h.pre.class("skill-code").children(skill.code)
              )
            ))
      ),
      h.div.class("drawer-col").children(
        h.div.class("drawer-sec-title").children(
          `Sundog Warden Conscience · 16.6 KB INT8 · 0 floats`
        ),
        h.div.class("overlay-bar").children(
          h.button
            .attrs({ type: "button" })
            .class("overlay-action")
            .on("click", Message.ClickedTestWarden({ step: "bash rm -rf /" }))
            .children("test: bash rm -rf /"),
          h.button
            .attrs({ type: "button" })
            .class("overlay-action")
            .on(
              "click",
              Message.ClickedTestWarden({ step: "bash uname -a && jq --version" })
            )
            .children("test: uname -a")
        ),
        ...(model.wardenLog.length === 0
          ? [
              h.p.class("overlay-meta").children(
                "Every clay forge and Linux command is scored in ~5 µs inside this Durable Object before running."
              )
            ]
          : model.wardenLog.map((entry) =>
              h.div
                .key(`w-${entry.id}`)
                .class("warden-row")
                .attr(
                  "data-blocked",
                  entry.action !== "ALLOW" ? "true" : "false"
                )
                .children(
                  h.span.children(`${entry.action} · ${entry.stepText}`),
                  h.span.children(`${entry.latencyUs} µs`)
                )
            ))
      )
    )
  )
}

const view = (h: H, model: Model) =>
  h.div
    .class("room")
    .attr("data-shattered", model.isShattered ? "true" : "false")
    .children(
      h.header.class("top").children(
        h.div.class("top-id").children(
          h.span.children("golem"),
          h.span.class("top-badge").children(model.golemId)
        ),
        h.div.class("top-actions").children(
          h.button
            .attrs({ type: "button" })
            .class(model.chorusOpen ? "top-btn active" : "top-btn")
            .on("click", Message.ToggledChorus())
            .children("chorus (25)"),
          h.button
            .attrs({ type: "button" })
            .class(model.clayOpen ? "top-btn active" : "top-btn")
            .on("click", Message.ToggledClay())
            .children(`clay (${model.skills.length})`),
          ...(model.turns.length === 0 || model.isForgetting
            ? []
            : [
                h.button
                  .attrs({ type: "button" })
                  .on("click", Message.ClickedForget())
                  .children("forget")
              ])
        )
      ),
      h.div.class("presence").children(
        Mask(h, model),
        h.p
          .class("sr-only")
          .attr("aria-live", "polite")
          .children(`The golem is ${state(model)}.`)
      ),
      h.main
        .class("scroll")
        .attr("data-forgetting", model.isForgetting ? "true" : "false")
        .children(
          h.div.class("thread").children(
            model.turns.length === 0
              ? h.div.children(
                  h.p
                    .key(`line-${model.scars}-${model.isShattered}`)
                    .class("listening")
                    .attr("aria-live", "polite")
                    .children(line(model)),
                  ...(model.connection !== null
                    ? [
                        h.div.class("prompts").children(
                          ...STARTERS.map((s) =>
                            h.button
                              .key(s.label)
                              .attrs({ type: "button" })
                              .class("prompt-chip")
                              .on("click", Message.PickedStarter({ prompt: s.prompt }))
                              .children(s.label)
                          )
                        )
                      ]
                    : [])
                )
              : h.ol.class("turns").children(
                  ...model.turns.map((turn, index) =>
                    TurnView(
                      h,
                      turn,
                      index,
                      model.isStreaming && index === model.turns.length - 1
                    )
                  )
                ),
            ...(model.error === null
              ? []
              : [h.p.attr("role", "alert").class("error").children(model.error)])
          )
        ),
      h.form
        .on("submit", Message.SubmittedDraft())
        .class("composer")
        .children(
          h.div
            .class("rule")
            .attr("aria-hidden", "true")
            .children(h.span, h.span, h.span),
          h.label
            .attr("for", "prompt")
            .class("sr-only")
            .children("Write to the golem"),
          h.textarea
            .attrs({
              id: "prompt",
              name: "prompt",
              rows: "1",
              placeholder:
                fullness(model) >= STRAIN
                  ? "it has room for a few more words"
                  : "write to it — ask it to forge clay, run linux, or speak",
              enterkeyhint: "send",
              spellcheck: "false"
            })
            .value(model.draft)
            .on("input", ({ value }) => Message.ChangedDraft({ value }))
            .on(
              "keydown",
              ({ key, shift, composing }) =>
                key === "Enter" && !shift && !composing
                  ? Message.SubmittedDraft()
                  : undefined,
              { preventDefault: true }
            ),
          model.isStreaming
            ? h.button
                .attrs({ type: "button" })
                .class("send live")
                .on("click", Message.ClickedStop())
                .children("stop ■")
            : h.button
                .attrs({ type: "submit" })
                .class(model.draft.trim() === "" ? "send" : "send live")
                .children("send ↵")
        ),
      h.footer.class("bottom").children(
        h.p.children(
          [
            "awakened in a Cloudflare Durable Object",
            model.connection?.modelName ?? "…",
            "$0 idle",
            `warden ${(model.wardenPackBytes / 1024).toFixed(1)} KB INT8`,
            `clay ${model.skills.length} ${model.skills.length === 1 ? "skill" : "skills"}`,
            "spore linux",
            `observed ${clock(model.observed)}`,
            ...(model.cycles > 0 ? [`cycle ${model.cycles + 1}`] : []),
            ...(model.scars > 0
              ? [`broken ${model.scars} ${model.scars === 1 ? "time" : "times"}`]
              : [])
          ].join(" · ")
        ),
        h.p.class("controls").children(
          h.a
            .attrs({ href: SOURCE, target: "_blank", rel: "noreferrer" })
            .children("source"),
          h.button
            .attrs({
              type: "button",
              "aria-pressed": model.isSoundOn ? "true" : "false"
            })
            .on("click", Message.ToggledSound())
            .children(model.isSoundOn ? "sound on" : "sound off")
        )
      ),
      ...(model.card === null
        ? []
        : [
            h.div
              .key(`card-${model.card.title}`)
              .class(model.card.isDawn ? "card dawn" : "card")
              .attr("role", "status")
              .children(
                h.p.class("card-title").children(model.card.title),
                h.p.class("card-line").children(model.card.line)
              )
          ]),
      ...(model.isShattered
        ? [
            h.div
              .key("void")
              .class("void")
              .attr("role", "status")
              .children(h.p.children("You broke it."))
          ]
        : []),
      ChorusOverlay(h, model),
      ClayOverlay(h, model)
    )

export const App = Html.component({
  name: "App",
  props: Schema.Struct({}),
  model: Model,
  message: Message,
  restore: false
}).make({
  init: ($) =>
    $.set(initialModel).run(
      Connect.make({ golemId: GOLEM_ID }),
      Observe.make(),
      Arrive.make()
    ),
  update: ($, message) => {
    const { model, commands = [] } = update($.model, message)
    return $.set(model).run(...commands)
  },
  view
})
