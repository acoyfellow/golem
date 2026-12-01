import { GolemDO, type GolemEnv } from "./golem-do"

export { GolemDO }

const VALID_ID = /^[a-zA-Z0-9_-]{1,48}$/
const CHORUS_COUNT = 25

const resolveGolemId = (request: Request, url: URL): string => {
  const fromQuery = url.searchParams.get("golem")?.trim() ?? ""
  if (VALID_ID.test(fromQuery)) return fromQuery
  const fromHeader = request.headers.get("x-golem-id")?.trim() ?? ""
  if (VALID_ID.test(fromHeader)) return fromHeader
  return "default"
}

const extractDelta = (line: string): string => {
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

const handleChorus = async (request: Request, env: GolemEnv): Promise<Response> => {
  const body = (await request.json().catch(() => ({}))) as {
    readonly prompt?: string
    readonly count?: number
  }
  const prompt = (body.prompt ?? "What does clay remember in the dark?").trim().slice(0, 240)
  const count = Math.max(1, Math.min(Number(body.count ?? CHORUS_COUNT) || CHORUS_COUNT, 25))
  const encoder = new TextEncoder()
  const batchId = crypto.randomUUID().slice(0, 6)

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (payload: Record<string, unknown>) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
      }

      const batchStart = performance.now()
      send({ type: "start", count, batchId, prompt })

      await Promise.all(
        Array.from({ length: count }, async (_, idx) => {
          const golemId = `chorus-${batchId}-${String(idx + 1).padStart(2, "0")}`
          const t0 = performance.now()
          let ttftMs: number | null = null
          let tokens = 0
          try {
            const stub = env.GOLEM.get(env.GOLEM.idFromName(golemId))
            const res = await stub.fetch("https://golem.internal/api/chorus-turn", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-golem-id": golemId
              },
              body: JSON.stringify({ prompt })
            })
            if (!res.ok || !res.body) {
              send({ type: "cell_error", idx, golemId, error: `HTTP ${res.status}` })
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
                const delta = extractDelta(line)
                if (!delta) continue
                tokens += 1
                if (ttftMs === null) {
                  ttftMs = Math.round(performance.now() - t0)
                }
                send({ type: "cell_delta", idx, golemId, delta, ttftMs, tokens })
              }
            }
            const totalMs = Math.max(1, Math.round(performance.now() - t0))
            send({
              type: "cell_done",
              idx,
              golemId,
              ttftMs: ttftMs ?? totalMs,
              tokens,
              totalMs
            })
          } catch (err) {
            send({
              type: "cell_error",
              idx,
              golemId,
              error: err instanceof Error ? err.message : String(err)
            })
          }
        })
      )

      send({
        type: "batch_done",
        count,
        wallMs: Math.round(performance.now() - batchStart)
      })
      controller.close()
    }
  })

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache"
    }
  })
}

export default {
  async fetch(request: Request, env: GolemEnv): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: "golem",
        runtime: "cloudflare-durable-object",
        model: env.MODEL_ID ?? "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
      })
    }

    if (url.pathname === "/token" && request.method === "POST") {
      const golemId = resolveGolemId(request, url)
      return Response.json({
        model: env.MODEL_ID ?? "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        modelName: env.MODEL_NAME ?? "Llama 3.3 70B FP8 (Workers AI)",
        baseURL: `${url.origin}/v1`,
        apiKey: golemId,
        contextSize: 32768,
        maxTokens: 1024
      })
    }

    if (url.pathname === "/v1/models" && request.method === "GET") {
      const id = env.MODEL_ID ?? "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
      return Response.json({
        object: "list",
        data: [{ id, object: "model", owned_by: "cloudflare-workers-ai" }]
      })
    }

    if (url.pathname === "/api/chorus" && request.method === "POST") {
      return await handleChorus(request, env)
    }

    if (
      url.pathname.startsWith("/api/") ||
      url.pathname === "/v1/chat/completions"
    ) {
      const golemId = resolveGolemId(request, url)
      const stub = env.GOLEM.get(env.GOLEM.idFromName(golemId))
      const headers = new Headers(request.headers)
      headers.set("x-golem-id", golemId)
      return stub.fetch(new Request(request, { headers }))
    }

    return env.ASSETS.fetch(request)
  }
}
