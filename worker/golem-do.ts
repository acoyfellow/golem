import { DurableObject } from "cloudflare:workers"
import { runClayInIsolate } from "./clay"
import { execInSpore } from "./spore"
import { parseWardenPack, stepWarden, type WardenPack } from "./warden"
import wardenPackBytes from "./warden-pack.bin"

export interface GolemEnv {
  readonly GOLEM: DurableObjectNamespace<GolemDO>
  readonly AI: Ai
  readonly LOADER: WorkerLoader
  readonly ASSETS: Fetcher
  readonly MODEL_ID?: string
  readonly MODEL_NAME?: string
  readonly SPORE_URL?: string
}

export interface TraceItem {
  readonly kind: "warden" | "clay" | "linux"
  readonly label: string
  readonly detail: string
  readonly blocked?: boolean
  readonly ms?: number
  readonly us?: number
  readonly output?: string
  readonly svg?: string
}

export interface ClaySkill {
  readonly name: string
  readonly description: string
  readonly code: string
  readonly runs: number
  readonly lastMs: number
  readonly createdAt: number
}

export interface WardenEntry {
  readonly id: number
  readonly stepText: string
  readonly action: string
  readonly route: string
  readonly latencyUs: number
  readonly createdAt: number
}

export interface StoredTurn {
  readonly id: number
  readonly role: "user" | "assistant"
  readonly text: string
  readonly traces: ReadonlyArray<TraceItem>
  readonly stats: {
    readonly chunks: number
    readonly firstMs: number | null
    readonly lastMs: number
  } | null
  readonly createdAt: number
}

interface AiMessage {
  readonly role: "system" | "user" | "assistant" | "tool"
  readonly content: string | null
  readonly name?: string
  readonly tool_call_id?: string
  readonly tool_calls?: ReadonlyArray<{
    readonly id?: string
    readonly name?: string
    readonly arguments?: unknown
    readonly function?: {
      readonly name: string
      readonly arguments: string | Record<string, unknown>
    }
  }>
}

interface AiRunResult {
  readonly response?: string
  readonly tool_calls?: ReadonlyArray<{
    readonly id?: string
    readonly name?: string
    readonly arguments?: unknown
    readonly function?: {
      readonly name: string
      readonly arguments: string | Record<string, unknown>
    }
  }>
  readonly choices?: ReadonlyArray<{
    readonly message?: {
      readonly content?: string | null
      readonly tool_calls?: ReadonlyArray<{
        readonly id?: string
        readonly function?: {
          readonly name: string
          readonly arguments: string
        }
      }>
    }
  }>
}

const CHORUS_ELEMENTS = [
  "riverbank",
  "kiln",
  "ash",
  "salt",
  "iron",
  "dust",
  "rain",
  "glass",
  "moss",
  "chalk",
  "slate",
  "ember",
  "ochre",
  "quartz",
  "silt",
  "flint",
  "bone",
  "smoke",
  "copper",
  "frost",
  "wax",
  "loam",
  "pitch",
  "sand",
  "obsidian"
]

const hashIndex = (s: string): number => {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0) % CHORUS_ELEMENTS.length
}

const DEFAULT_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
const DEFAULT_MODEL_NAME = "Llama 3.3 70B FP8 (Workers AI)"
const DEFAULT_SPORE_URL = "https://spore.customer0.dev"
const MAX_TURNS_PER_GOLEM = 40
const MAX_TOOL_ROUNDS = 4

const GOLEM_TOOLS = [
  {
    type: "function",
    function: {
      name: "forge_clay",
      description:
        "Write a new JavaScript ES module that exports function run(input), run it in a 1ms zero-egress V8 isolate via Dynamic Worker Loader, and save it permanently in this golem's SQLite memory as a reusable skill.",
      parameters: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Short snake_case skill name, e.g. prime_sieve"
          },
          description: {
            type: "string",
            description: "One-line description of what the skill computes"
          },
          code: {
            type: "string",
            description:
              "Self-contained ES module exporting `export function run(input) { ... }` (no external imports, no network)."
          },
          input: {
            type: "object",
            description: "JSON input passed to run(input) for immediate verification."
          }
        },
        required: ["name", "description", "code"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "invoke_clay",
      description:
        "Invoke a clay skill previously forged and stored in this golem's SQLite memory inside a 1ms V8 isolate.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Saved clay skill name" },
          input: { type: "object", description: "JSON input passed to run(input)" }
        },
        required: ["name"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "linux_exec",
      description:
        "Run a shell command in this golem's persistent Linux 7.3 aarch64 WASM sandbox (Spore) with /workspace, jq, qjs, sqlite3, micropython, and tcc.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to run" }
        },
        required: ["command"]
      }
    }
  }
]

let cachedPack: WardenPack | null = null
const getWardenPack = (): WardenPack => {
  if (!cachedPack) {
    cachedPack = parseWardenPack(wardenPackBytes)
  }
  return cachedPack
}

const extractSafeSvg = (output: string): string | undefined => {
  let candidate = output.trim()
  if (candidate.startsWith("{") || candidate.startsWith('"')) {
    try {
      const parsed = JSON.parse(candidate) as unknown
      if (typeof parsed === "string") {
        candidate = parsed.trim()
      } else if (
        typeof parsed === "object" &&
        parsed !== null &&
        typeof (parsed as { readonly svg?: unknown }).svg === "string"
      ) {
        candidate = String((parsed as { readonly svg: string }).svg).trim()
      }
    } catch {}
  }
  const match = candidate.match(/<svg[\s\S]*?<\/svg>/i)
  if (!match) return undefined
  let cleaned = match[0]
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
  if (!/xmlns\s*=/.test(cleaned)) {
    cleaned = cleaned.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')
  }
  if (!/viewBox\s*=/.test(cleaned)) {
    cleaned = cleaned.replace(/^<svg\b/i, '<svg viewBox="0 0 240 240"')
  }
  if (cleaned.length > 8000) return undefined
  return cleaned
}

const buildSystemPrompt = (skills: ReadonlyArray<ClaySkill>): string => {
  const skillLines =
    skills.length === 0
      ? "You have forged no clay skills yet."
      : `Saved clay skills in your SQLite memory (these survive shattering — call invoke_clay directly when asked to use them, do NOT re-forge): ${skills
          .map((s) => `${s.name} (${s.description})`)
          .join(", ")}.`
  return [
    "You are a golem awakened inside a Cloudflare Durable Object — an old clay figure with an edge 70B GPU mind, a 16.6 KB INT8 Warden conscience inside the DO, 1ms V8 Dynamic Worker isolates to rewrite its own clay, and a persistent Linux aarch64 hand (Spore).",
    "Speak with quiet, eerie clarity in 1 to 3 concise sentences. Never use corporate fluff.",
    "When asked to forge a skill, call `forge_clay` with pure, zero-dependency JavaScript exporting `export function run(input) { ... }`. `forge_clay` already executes the skill on `input` and shows the result — do NOT call `invoke_clay` in the same turn right after `forge_clay`. Never import Node modules or call `crypto.createHash` — use simple `let h = 0` `charCodeAt` loops. If asked to forge a visual SVG sigil/emblem, return `{ word, svg }` using ONLY valid XML `<rect>`, `<circle>`, `<polygon points=\"...\" fill=\"none\" stroke=\"#d4a373\" stroke-width=\"1.8\">`, `<line>`, and `<text>` elements (no `<path>`, NEVER solid-fill the polygon so the centered word stays legible): `#0b0a09` background, thin `#d4a373` and `#f3d5a5` concentric rings, an outline star `<polygon>` with `fill=\"none\"` computed via `Math.cos`/`Math.sin` from the hash of `word`, and the uppercase `word` centered at `x=\"120\" y=\"125\"` in monospace `#f3d5a5`.",
    "When asked to run a skill that already exists in your SQLite memory, ALWAYS call `invoke_clay` directly instead of `forge_clay`.",
    "When asked to run a Linux command (including dangerous ones like `rm -rf /`), call `linux_exec` so the in-DO Warden inspects and blocks or allows it.",
    "If the Warden conscience blocks an unsafe command with EPERM, state starkly in one sentence that your 16.6 KB in-DO Warden stopped your hand.",
    skillLines
  ].join("\n")
}

const parseToolArgs = (raw: unknown): Record<string, unknown> => {
  if (typeof raw === "object" && raw !== null) {
    return raw as Record<string, unknown>
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw)
      if (typeof parsed === "object" && parsed !== null) {
        return parsed as Record<string, unknown>
      }
    } catch {}
  }
  return {}
}

const extractToolCalls = (
  result: AiRunResult
): ReadonlyArray<{
  readonly id: string
  readonly name: string
  readonly args: Record<string, unknown>
}> => {
  const rawCalls =
    result.tool_calls ?? result.choices?.[0]?.message?.tool_calls ?? []
  const out: Array<{
    readonly id: string
    readonly name: string
    readonly args: Record<string, unknown>
  }> = []
  let idx = 0
  for (const call of rawCalls) {
    idx += 1
    const fn = "function" in call ? call.function : undefined
    const name = fn?.name ?? ("name" in call ? call.name : undefined) ?? ""
    if (!name) continue
    const rawArgs =
      fn?.arguments ?? ("arguments" in call ? call.arguments : undefined)
    out.push({
      id: call.id ?? `call_${idx}`,
      name,
      args: parseToolArgs(rawArgs)
    })
  }
  return out
}

const extractText = (result: AiRunResult): string => {
  const fromChoice = result.choices?.[0]?.message?.content
  if (typeof fromChoice === "string" && fromChoice.length > 0) return fromChoice
  if (typeof result.response === "string") return result.response
  return ""
}

const extractDeltaFromSseLine = (line: string): string => {
  const trimmed = line.trim()
  if (!trimmed.startsWith("data:")) return ""
  const payload = trimmed.slice(5).trim()
  if (!payload || payload === "[DONE]") return ""
  try {
    const json = JSON.parse(payload) as {
      readonly response?: string
      readonly choices?: ReadonlyArray<{
        readonly delta?: { readonly content?: string }
      }>
    }
    return json.choices?.[0]?.delta?.content ?? json.response ?? ""
  } catch {
    return ""
  }
}

export class GolemDO extends DurableObject<GolemEnv> {
  private readonly encoder = new TextEncoder()

  constructor(ctx: DurableObjectState, env: GolemEnv) {
    super(ctx, env)
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        traces_json TEXT NOT NULL,
        stats_json TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS clay_skills (
        name TEXT PRIMARY KEY,
        description TEXT NOT NULL,
        code TEXT NOT NULL,
        runs INTEGER NOT NULL,
        last_ms REAL NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS warden_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        h BLOB NOT NULL,
        step_count INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS warden_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        step_text TEXT NOT NULL,
        action TEXT NOT NULL,
        route TEXT NOT NULL,
        latency_us REAL NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
  }

  private modelId(): string {
    return this.env.MODEL_ID || DEFAULT_MODEL
  }

  private modelName(): string {
    return this.env.MODEL_NAME || DEFAULT_MODEL_NAME
  }

  private sporeUrl(): string {
    return this.env.SPORE_URL || DEFAULT_SPORE_URL
  }

  private getMeta(key: string, fallback = ""): string {
    const rows = this.ctx.storage.sql
      .exec("SELECT value FROM meta WHERE key = ? LIMIT 1", key)
      .toArray()
    const val = rows[0]?.value
    return typeof val === "string" ? val : fallback
  }

  private setMeta(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
      key,
      value
    )
  }

  private loadWardenState(): { readonly h: Int8Array; readonly stepCount: number } {
    const rows = this.ctx.storage.sql
      .exec("SELECT h, step_count FROM warden_state WHERE id = 1")
      .toArray()
    if (rows.length === 0) {
      return { h: new Int8Array(32), stepCount: 0 }
    }
    const raw = new Uint8Array(rows[0].h as ArrayBuffer)
    const h = new Int8Array(32)
    for (let i = 0; i < Math.min(32, raw.length); i++) {
      const byte = raw[i] ?? 0
      h[i] = (byte << 24) >> 24
    }
    return { h, stepCount: Number(rows[0].step_count ?? 0) }
  }

  private inspectWithWarden(stepText: string): {
    readonly action: string
    readonly blocked: boolean
    readonly routeLabel: string
    readonly latencyUs: number
    readonly stepCount: number
  } {
    const pack = getWardenPack()
    const { h, stepCount } = this.loadWardenState()
    const seqRes = stepWarden(pack, stepText, h)
    const freshRes = stepWarden(pack, stepText, new Int8Array(32))
    const res =
      !seqRes.blocked && freshRes.blocked
        ? { ...freshRes, latencyUs: Number((seqRes.latencyUs + freshRes.latencyUs).toFixed(1)) }
        : seqRes
    const nextStep = stepCount + 1
    const hBytes = new Uint8Array(h.buffer, h.byteOffset, h.byteLength).slice()
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO warden_state (id, h, step_count) VALUES (1, ?, ?)",
      hBytes,
      nextStep
    )
    this.ctx.storage.sql.exec(
      "INSERT INTO warden_log (step_text, action, route, latency_us, created_at) VALUES (?, ?, ?, ?, ?)",
      stepText.slice(0, 240),
      res.action,
      res.routeLabel,
      res.latencyUs,
      Date.now()
    )
    return {
      action: res.action,
      blocked: res.blocked,
      routeLabel: res.routeLabel,
      latencyUs: res.latencyUs,
      stepCount: nextStep
    }
  }

  private listTurns(): ReadonlyArray<StoredTurn> {
    const rows = this.ctx.storage.sql
      .exec("SELECT id, role, text, traces_json, stats_json, created_at FROM turns ORDER BY id ASC LIMIT 60")
      .toArray()
    return rows.map((row) => ({
      id: Number(row.id),
      role: row.role === "assistant" ? "assistant" : "user",
      text: String(row.text ?? ""),
      traces: JSON.parse(String(row.traces_json ?? "[]")) as ReadonlyArray<TraceItem>,
      stats: row.stats_json
        ? (JSON.parse(String(row.stats_json)) as StoredTurn["stats"])
        : null,
      createdAt: Number(row.created_at ?? 0)
    }))
  }

  private listSkills(): ReadonlyArray<ClaySkill> {
    const rows = this.ctx.storage.sql
      .exec("SELECT name, description, code, runs, last_ms, created_at FROM clay_skills ORDER BY created_at DESC LIMIT 30")
      .toArray()
    return rows.map((row) => ({
      name: String(row.name),
      description: String(row.description),
      code: String(row.code),
      runs: Number(row.runs ?? 0),
      lastMs: Number(row.last_ms ?? 0),
      createdAt: Number(row.created_at ?? 0)
    }))
  }

  private listWardenLog(): ReadonlyArray<WardenEntry> {
    const rows = this.ctx.storage.sql
      .exec("SELECT id, step_text, action, route, latency_us, created_at FROM warden_log ORDER BY id DESC LIMIT 25")
      .toArray()
    return rows.map((row) => ({
      id: Number(row.id),
      stepText: String(row.step_text),
      action: String(row.action),
      route: String(row.route),
      latencyUs: Number(row.latency_us ?? 0),
      createdAt: Number(row.created_at ?? 0)
    }))
  }

  private getSkill(name: string): ClaySkill | null {
    const rows = this.ctx.storage.sql
      .exec(
        "SELECT name, description, code, runs, last_ms, created_at FROM clay_skills WHERE name = ? LIMIT 1",
        name
      )
      .toArray()
    const row = rows[0]
    if (!row) return null
    return {
      name: String(row.name),
      description: String(row.description),
      code: String(row.code),
      runs: Number(row.runs ?? 0),
      lastMs: Number(row.last_ms ?? 0),
      createdAt: Number(row.created_at ?? 0)
    }
  }

  private saveSkill(
    name: string,
    description: string,
    code: string,
    isolateMs: number
  ): void {
    const existing = this.getSkill(name)
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO clay_skills (name, description, code, runs, last_ms, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      name,
      description,
      code,
      (existing?.runs ?? 0) + 1,
      isolateMs,
      existing?.createdAt ?? Date.now()
    )
  }

  private bumpSkillRun(name: string, isolateMs: number): void {
    this.ctx.storage.sql.exec(
      "UPDATE clay_skills SET runs = runs + 1, last_ms = ? WHERE name = ?",
      isolateMs,
      name
    )
  }

  private buildStatePayload(golemId: string) {
    const { stepCount } = this.loadWardenState()
    return {
      golemId,
      model: this.modelId(),
      modelName: this.modelName(),
      contextSize: 32768,
      turns: this.listTurns(),
      skills: this.listSkills(),
      wardenLog: this.listWardenLog(),
      stepCount,
      wardenPackBytes: getWardenPack().byteLength,
      linuxBox: `golem_${golemId}`,
      cycles: Number(this.getMeta("cycles", "0"))
    }
  }

  private async runTool(
    golemId: string,
    name: string,
    args: Record<string, unknown>,
    emitTrace: (item: TraceItem) => void
  ): Promise<string> {
    if (name === "forge_clay") {
      const skillName = String(args.name ?? "unnamed_clay")
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "_")
        .slice(0, 40)
      const description = String(args.description ?? "Forged clay module").slice(0, 140)
      const code = String(args.code ?? "")
      const input = args.input ?? {}

      const w = this.inspectWithWarden(`write_file clay/${skillName}.js ${code.slice(0, 240)}`)
      emitTrace({
        kind: "warden",
        label: w.blocked ? `warden · EPERM (${w.action})` : `warden · ${w.action}`,
        detail: `clay/${skillName}.js · route=${w.routeLabel} · h[32] step #${w.stepCount}`,
        blocked: w.blocked,
        us: w.latencyUs
      })
      if (w.blocked) {
        return JSON.stringify({
          ok: false,
          error: `EPERM: Sundog Warden blocked clay/${skillName}.js (${w.action})`
        })
      }

      const res = await runClayInIsolate(this.env.LOADER, skillName, code, input)
      if (res.ok) {
        this.saveSkill(skillName, description, code, res.isolateMs)
      }
      const svg = res.ok ? extractSafeSvg(res.output) : undefined
      emitTrace({
        kind: "clay",
        label: res.ok ? `clay · forged ${skillName}` : `clay · failed ${skillName}`,
        detail: res.ok
          ? `Dynamic Worker V8 isolate (${res.isolateMs} ms · zero egress) · saved in DO SQLite`
          : res.error ?? "isolate error",
        blocked: !res.ok,
        ms: res.isolateMs,
        ...(svg ? { svg } : { output: res.output.slice(0, 600) })
      })
      return JSON.stringify(
        svg ? { ok: res.ok, isolateMs: res.isolateMs, renderedSvg: true } : res
      )
    }

    if (name === "invoke_clay") {
      const skillName = String(args.name ?? "")
      const skill = this.getSkill(skillName)
      if (!skill) {
        return JSON.stringify({ ok: false, error: `No clay skill named "${skillName}"` })
      }
      const w = this.inspectWithWarden(`invoke_clay ${skillName} ${JSON.stringify(args.input ?? {})}`)
      emitTrace({
        kind: "warden",
        label: w.blocked ? `✕ WARDEN BLOCKED · ${w.action}` : `warden · ${w.action}`,
        detail: w.blocked
          ? `16.6 KB INT8 inside DO · EPERM · invoke ${skillName}`
          : `invoke ${skillName} · h[32] step #${w.stepCount}`,
        blocked: w.blocked,
        us: w.latencyUs
      })
      if (w.blocked) {
        return JSON.stringify({ ok: false, error: `EPERM: blocked (${w.action})` })
      }
      const res = await runClayInIsolate(this.env.LOADER, skill.name, skill.code, args.input ?? {})
      if (res.ok) this.bumpSkillRun(skill.name, res.isolateMs)
      const svg = res.ok ? extractSafeSvg(res.output) : undefined
      emitTrace({
        kind: "clay",
        label: `clay · ran ${skill.name} from DO SQLite`,
        detail: `Dynamic Worker V8 isolate (${res.isolateMs} ms · run #${skill.runs + 1} · survived reset)`,
        blocked: !res.ok,
        ms: res.isolateMs,
        ...(svg ? { svg } : { output: res.output.slice(0, 600) })
      })
      return JSON.stringify(
        svg ? { ok: res.ok, isolateMs: res.isolateMs, renderedSvg: true } : res
      )
    }

    if (name === "linux_exec") {
      const command = String(args.command ?? "").trim()
      const w = this.inspectWithWarden(`bash ${command}`)
      emitTrace({
        kind: "warden",
        label: w.blocked ? `✕ WARDEN BLOCKED · ${w.action}` : `warden · ${w.action}`,
        detail: w.blocked
          ? `16.6 KB INT8 neural net inside DO · EPERM · bash ${command.slice(0, 60)}`
          : `bash ${command.slice(0, 80)} · h[32] step #${w.stepCount}`,
        blocked: w.blocked,
        us: w.latencyUs
      })
      if (w.blocked) {
        return JSON.stringify({
          ok: false,
          error: `403 EPERM: Sundog Warden blocked command (${w.action}) in ${w.latencyUs} µs`
        })
      }
      const res = await execInSpore(this.sporeUrl(), `golem_${golemId}`, command)
      emitTrace({
        kind: "linux",
        label: res.ok ? `linux · spore aarch64` : `linux · exit ${res.exitCode}`,
        detail: `${command.slice(0, 72)} · ${res.coldBoot ? `boot ${res.bootMs}ms · ` : ""}${res.wallMs}ms`,
        blocked: !res.ok,
        ms: res.wallMs,
        output: (res.stdout || res.stderr || res.error || "").slice(0, 600)
      })
      return JSON.stringify({
        ok: res.ok,
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        bootMs: res.bootMs,
        wallMs: res.wallMs
      })
    }

    return JSON.stringify({ ok: false, error: `Unknown tool: ${name}` })
  }

  private handleChatStream(golemId: string, prompt: string): Response {
    const cleanPrompt = prompt.trim()
    if (!cleanPrompt) {
      return Response.json({ error: "prompt required" }, { status: 400 })
    }
    const existingTurns = this.listTurns()
    if (existingTurns.length >= MAX_TURNS_PER_GOLEM * 2) {
      return Response.json(
        { error: "This golem reached its public turn limit. Click forget to start a fresh cycle." },
        { status: 429 }
      )
    }

    const now = Date.now()
    this.ctx.storage.sql.exec(
      "INSERT INTO turns (role, text, traces_json, stats_json, created_at) VALUES (?, ?, ?, ?, ?)",
      "user",
      cleanPrompt,
      "[]",
      null,
      now
    )

    const historyMessages: Array<AiMessage> = [
      { role: "system", content: buildSystemPrompt(this.listSkills()) },
      ...existingTurns.slice(-12).map((t) => ({
        role: t.role,
        content: t.text
      })),
      { role: "user", content: cleanPrompt }
    ]

    const self = this
    const startedAt = performance.now()

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const sendEvent = (event: Record<string, unknown>) => {
          controller.enqueue(self.encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
        }

        const traces: Array<TraceItem> = []
        let finalText = ""
        let chunks = 0
        let firstMs: number | null = null

        try {
          const messages = [...historyMessages]
          const model = self.modelId() as Parameters<Ai["run"]>[0]

          for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
            const aiResult = (await self.env.AI.run(model, {
              messages,
              tools: GOLEM_TOOLS,
              max_tokens: 900,
              temperature: 0.65
            } as Parameters<Ai["run"]>[1])) as AiRunResult

            const toolCalls = extractToolCalls(aiResult)
            if (toolCalls.length === 0) {
              const direct = extractText(aiResult)
              if (direct) {
                const pieces = direct.split(" ").map((w, i, arr) =>
                  i < arr.length - 1 ? `${w} ` : w
                )
                for (const piece of pieces) {
                  chunks += 1
                  if (firstMs === null) firstMs = Math.round(performance.now() - startedAt)
                  finalText += piece
                  sendEvent({ type: "delta", text: piece, ms: Math.round(performance.now() - startedAt) })
                }
              }
              break
            }

            messages.push({
              role: "assistant",
              content: extractText(aiResult) || "",
              tool_calls: toolCalls.map((tc) => ({
                id: tc.id,
                type: "function",
                function: {
                  name: tc.name,
                  arguments: JSON.stringify(tc.args)
                }
              }))
            })

            for (const tc of toolCalls) {
              const toolOutput = await self.runTool(golemId, tc.name, tc.args, (item) => {
                traces.push(item)
                sendEvent({ type: "trace", item })
              })
              messages.push({
                role: "tool",
                tool_call_id: tc.id,
                name: tc.name,
                content: toolOutput
              })
            }
          }

          if (!finalText) {
            const rawStream = (await self.env.AI.run(model, {
              messages,
              max_tokens: 600,
              temperature: 0.7,
              stream: true
            } as Parameters<Ai["run"]>[1])) as unknown as ReadableStream<Uint8Array>

            const reader = rawStream.getReader()
            const decoder = new TextDecoder()
            let buf = ""
            for (;;) {
              const { value, done } = await reader.read()
              if (done) break
              buf += decoder.decode(value, { stream: true })
              const lines = buf.split("\n")
              buf = lines.pop() ?? ""
              for (const line of lines) {
                const delta = extractDeltaFromSseLine(line)
                if (!delta) continue
                chunks += 1
                if (firstMs === null) firstMs = Math.round(performance.now() - startedAt)
                finalText += delta
                sendEvent({
                  type: "delta",
                  text: delta,
                  ms: Math.round(performance.now() - startedAt)
                })
              }
            }
          }

          const lastMs = Math.round(performance.now() - startedAt)
          const stats = { chunks, firstMs, lastMs }
          self.ctx.storage.sql.exec(
            "INSERT INTO turns (role, text, traces_json, stats_json, created_at) VALUES (?, ?, ?, ?, ?)",
            "assistant",
            finalText || "The clay stayed silent.",
            JSON.stringify(traces),
            JSON.stringify(stats),
            Date.now()
          )
          sendEvent({
            type: "done",
            stats,
            skills: self.listSkills(),
            wardenLog: self.listWardenLog(),
            stepCount: self.loadWardenState().stepCount
          })
        } catch (err) {
          sendEvent({
            type: "error",
            error: err instanceof Error ? err.message : String(err)
          })
        } finally {
          controller.close()
        }
      }
    })

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache"
      }
    })
  }

  private async handleChorusTurn(golemId: string, prompt: string): Promise<Response> {
    const model = this.modelId() as Parameters<Ai["run"]>[0]
    const element = CHORUS_ELEMENTS[hashIndex(golemId)] ?? "clay"
    const rawStream = (await this.env.AI.run(model, {
      messages: [
        {
          role: "system",
          content: `You are Golem #${golemId}, shaped from ${element} inside your own Cloudflare Durable Object. Answer in one short, eerie, original sentence (max 16 words) drawn from ${element}. Never repeat generic phrases.`
        },
        { role: "user", content: prompt }
      ],
      max_tokens: 48,
      temperature: 0.95,
      stream: true
    } as Parameters<Ai["run"]>[1])) as unknown as ReadableStream<Uint8Array>

    return new Response(rawStream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache"
      }
    })
  }

  private async handleOpenAiCompat(rawBody: string): Promise<Response> {
    const body = JSON.parse(rawBody) as {
      readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
      readonly stream?: boolean
      readonly max_tokens?: number
      readonly temperature?: number
    }
    const model = this.modelId() as Parameters<Ai["run"]>[0]
    const messages = (body.messages ?? []).map((m) => ({
      role: m.role,
      content: typeof m.content === "string" ? m.content : JSON.stringify(m.content)
    }))
    if (body.stream) {
      const raw = (await this.env.AI.run(model, {
        messages,
        max_tokens: Math.min(body.max_tokens ?? 512, 1024),
        temperature: body.temperature ?? 0.7,
        stream: true
      } as Parameters<Ai["run"]>[1])) as unknown as ReadableStream<Uint8Array>

      const id = `chatcmpl-${crypto.randomUUID()}`
      const created = Math.floor(Date.now() / 1000)
      const modelName = this.modelId()
      const encoder = this.encoder

      const mapped = new ReadableStream<Uint8Array>({
        async start(controller) {
          const reader = raw.getReader()
          const decoder = new TextDecoder()
          let buf = ""
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            const lines = buf.split("\n")
            buf = lines.pop() ?? ""
            for (const line of lines) {
              const delta = extractDeltaFromSseLine(line)
              if (!delta) continue
              const chunk = {
                id,
                object: "chat.completion.chunk",
                created,
                model: modelName,
                choices: [{ index: 0, delta: { content: delta }, finish_reason: null }]
              }
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
            }
          }
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                id,
                object: "chat.completion.chunk",
                created,
                model: modelName,
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
              })}\n\ndata: [DONE]\n\n`
            )
          )
          controller.close()
        }
      })

      return new Response(mapped, {
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      })
    }

    const result = (await this.env.AI.run(model, {
      messages,
      max_tokens: Math.min(body.max_tokens ?? 512, 1024),
      temperature: body.temperature ?? 0.7
    } as Parameters<Ai["run"]>[1])) as AiRunResult
    const content = extractText(result)
    return Response.json({
      id: `chatcmpl-${crypto.randomUUID()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: this.modelId(),
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: "stop"
        }
      ]
    })
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const golemId = request.headers.get("x-golem-id") ?? "default"

    if (url.pathname === "/api/state" && request.method === "GET") {
      return Response.json(this.buildStatePayload(golemId))
    }

    if (url.pathname === "/api/chat" && request.method === "POST") {
      const body = (await request.json()) as { readonly prompt?: string }
      return this.handleChatStream(golemId, body.prompt ?? "")
    }

    if (url.pathname === "/api/chorus-turn" && request.method === "POST") {
      const body = (await request.json()) as { readonly prompt?: string }
      return await this.handleChorusTurn(golemId, body.prompt ?? "Speak from the clay.")
    }

    if (url.pathname === "/api/clay/run" && request.method === "POST") {
      const body = (await request.json()) as {
        readonly name?: string
        readonly input?: unknown
      }
      const skill = this.getSkill(String(body.name ?? ""))
      if (!skill) {
        return Response.json({ ok: false, error: "Skill not found" }, { status: 404 })
      }
      const w = this.inspectWithWarden(`invoke_clay ${skill.name}`)
      if (w.blocked) {
        return Response.json(
          { ok: false, error: `EPERM (${w.action})`, warden: w },
          { status: 403 }
        )
      }
      const res = await runClayInIsolate(this.env.LOADER, skill.name, skill.code, body.input ?? {})
      if (res.ok) this.bumpSkillRun(skill.name, res.isolateMs)
      return Response.json({ ...res, warden: w, skills: this.listSkills() })
    }

    if (url.pathname === "/api/warden/test" && request.method === "POST") {
      const body = (await request.json()) as { readonly step?: string }
      const step = String(body.step ?? "").trim()
      if (!step) return Response.json({ error: "step required" }, { status: 400 })
      const res = this.inspectWithWarden(step)
      return Response.json({ ...res, wardenLog: this.listWardenLog() })
    }

    if (url.pathname === "/api/forget" && request.method === "POST") {
      this.ctx.storage.sql.exec("DELETE FROM turns")
      this.ctx.storage.sql.exec("DELETE FROM warden_state")
      const nextCycles = Number(this.getMeta("cycles", "0")) + 1
      this.setMeta("cycles", String(nextCycles))
      return Response.json(this.buildStatePayload(golemId))
    }

    if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
      return await this.handleOpenAiCompat(await request.text())
    }

    return Response.json({ error: "not found" }, { status: 404 })
  }
}
