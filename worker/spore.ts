export interface SporeExecResult {
  readonly ok: boolean
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly bootMs: number
  readonly execMs: number
  readonly coldBoot: boolean
  readonly wallMs: number
  readonly error?: string
}

export const execInSpore = async (
  sporeBaseUrl: string,
  boxName: string,
  cmd: string
): Promise<SporeExecResult> => {
  const t0 = performance.now()
  const safeBox = boxName.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "golem"
  const url = `${sporeBaseUrl.replace(/\/$/, "")}/api/exec?box=${encodeURIComponent(safeBox)}`
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cmd, timeoutMs: 8000 })
    })
    const wallMs = Math.round(performance.now() - t0)
    const data = (await res.json()) as {
      readonly ok?: boolean
      readonly exitCode?: number
      readonly stdout?: string
      readonly stderr?: string
      readonly bootMs?: number
      readonly execMs?: number
      readonly coldBoot?: boolean
      readonly error?: string
    }
    if (!res.ok) {
      return {
        ok: false,
        exitCode: data.exitCode ?? res.status,
        stdout: (data.stdout ?? "").slice(0, 4000),
        stderr: (data.stderr ?? data.error ?? `HTTP ${res.status}`).slice(0, 2000),
        bootMs: data.bootMs ?? 0,
        execMs: data.execMs ?? 0,
        coldBoot: Boolean(data.coldBoot),
        wallMs,
        error: data.error ?? `Spore returned HTTP ${res.status}`
      }
    }
    return {
      ok: data.ok !== false,
      exitCode: data.exitCode ?? 0,
      stdout: (data.stdout ?? "").slice(0, 4000),
      stderr: (data.stderr ?? "").slice(0, 2000),
      bootMs: data.bootMs ?? 0,
      execMs: data.execMs ?? 0,
      coldBoot: Boolean(data.coldBoot),
      wallMs
    }
  } catch (err) {
    return {
      ok: false,
      exitCode: -1,
      stdout: "",
      stderr: "",
      bootMs: 0,
      execMs: 0,
      coldBoot: false,
      wallMs: Math.round(performance.now() - t0),
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
