export interface ClayRunResult {
  readonly ok: boolean
  readonly output: string
  readonly isolateMs: number
  readonly error?: string
}

const MAX_CLAY_BYTES = 12_000

const HOST_MODULE = `import * as clay from "./clay.js";
export default {
  async fetch(request) {
    try {
      const payload = await request.json();
      const fn = typeof clay.run === "function" ? clay.run : typeof clay.default === "function" ? clay.default : null;
      if (!fn) {
        return Response.json({ ok: false, error: "Clay module must export function run(input)" });
      }
      const result = await fn(payload);
      const output = typeof result === "string" ? result : JSON.stringify(result, null, 2);
      return Response.json({ ok: true, output: String(output ?? "").slice(0, 6000) });
    } catch (err) {
      return Response.json({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  }
};`

const shortHash = async (text: string): Promise<string> => {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

export const runClayInIsolate = async (
  loader: WorkerLoader,
  skillName: string,
  code: string,
  input: unknown
): Promise<ClayRunResult> => {
  if (code.length > MAX_CLAY_BYTES) {
    return {
      ok: false,
      output: "",
      isolateMs: 0,
      error: `Clay module exceeds ${MAX_CLAY_BYTES} character limit`
    }
  }
  const t0 = performance.now()
  try {
    const hash = await shortHash(`${skillName}:${code}`)
    const worker = loader.get(`clay:${hash}`, () => ({
      compatibilityDate: "2026-09-30",
      compatibilityFlags: ["nodejs_compat"],
      mainModule: "host.js",
      modules: {
        "host.js": HOST_MODULE,
        "clay.js": code
      },
      globalOutbound: null,
      env: {}
    }))
    const response = await worker.getEntrypoint().fetch(
      new Request("https://clay.golem.internal/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input ?? {})
      })
    )
    const body = (await response.json()) as {
      readonly ok?: boolean
      readonly output?: string
      readonly error?: string
    }
    const isolateMs = Math.round((performance.now() - t0) * 10) / 10
    if (body.ok !== true) {
      return {
        ok: false,
        output: "",
        isolateMs,
        error: body.error ?? "Clay execution failed"
      }
    }
    return {
      ok: true,
      output: body.output ?? "",
      isolateMs
    }
  } catch (err) {
    return {
      ok: false,
      output: "",
      isolateMs: Math.round((performance.now() - t0) * 10) / 10,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
