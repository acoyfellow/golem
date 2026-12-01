import { execFileSync } from "node:child_process"
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

const require = createRequire(import.meta.url)
const { chromium } = require("/Users/jcoeyman/cloudflare/porch/node_modules/playwright-core")

const OUT_DIR = join(process.cwd(), "media")
const TMP_DIR = "/tmp/golem-rec"
mkdirSync(OUT_DIR, { recursive: true })
rmSync(TMP_DIR, { recursive: true, force: true })
mkdirSync(TMP_DIR, { recursive: true })

const URL = `https://golem.customer0.dev/?golem=demo_${Date.now().toString(36)}`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function glide(page, x, y, steps = 18) {
  await page.mouse.move(x, y, { steps })
}

async function clickEl(page, locator, pauseAfter = 250) {
  const box = await locator.boundingBox()
  if (!box) throw new Error("Element not visible for click")
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  await glide(page, cx, cy, 18)
  await sleep(90)
  await page.mouse.click(cx, cy)
  await sleep(pauseAfter)
}

async function typeHuman(page, text) {
  for (const ch of text) {
    await page.keyboard.type(ch)
    await sleep(ch === " " ? 42 : 28)
  }
}

async function main() {
  const browser = await chromium.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--use-fake-ui-for-media-stream"
    ]
  })

  const context = await browser.newContext({
    viewport: { width: 1440, height: 1080 },
    deviceScaleFactor: 1,
    recordVideo: {
      dir: TMP_DIR,
      size: { width: 1440, height: 1080 }
    }
  })

  const page = await context.newPage()

  await page.addInitScript(() => {
    window.__audioChunks = []
    window.__audioRecorder = null
    window.__audioStartMs = performance.now()
    const origConnect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (dest, ...rest) {
      try {
        if (dest && this.context && dest === this.context.destination) {
          if (!this.context.__recDest) {
            const recDest = this.context.createMediaStreamDestination()
            this.context.__recDest = recDest
            const mr = new MediaRecorder(recDest.stream, {
              mimeType: "audio/webm;codecs=opus"
            })
            mr.ondataavailable = (ev) => {
              if (ev.data && ev.data.size > 0) window.__audioChunks.push(ev.data)
            }
            mr.start(100)
            window.__audioRecorder = mr
            window.__audioStartMs = performance.now()
          }
          origConnect.call(this, this.context.__recDest, ...rest)
        }
      } catch {}
      return origConnect.call(this, dest, ...rest)
    }

    window.addEventListener("DOMContentLoaded", () => {
      const dot = document.createElement("div")
      dot.id = "__rec_cursor"
      dot.style.cssText =
        "position:fixed;left:-40px;top:-40px;width:18px;height:18px;border-radius:50%;border:1.5px solid rgba(230,228,223,0.75);background:rgba(230,228,223,0.14);pointer-events:none;z-index:99999;transform:translate(-50%,-50%);transition:transform 0.08s ease;"
      document.body.appendChild(dot)
      window.addEventListener("mousemove", (e) => {
        dot.style.left = `${e.clientX}px`
        dot.style.top = `${e.clientY}px`
      })
      window.addEventListener("mousedown", () => {
        dot.style.transform = "translate(-50%,-50%) scale(0.72)"
      })
      window.addEventListener("mouseup", () => {
        dot.style.transform = "translate(-50%,-50%) scale(1)"
      })
    })
  })

  const navStart = Date.now()
  await page.goto(URL, { waitUntil: "networkidle" })
  await sleep(3900)

  const mask = page.locator("button.mask")
  const maskBox = await mask.boundingBox()
  if (maskBox) {
    const mx = maskBox.x + maskBox.width / 2
    const my = maskBox.y + maskBox.height / 2
    await glide(page, mx - 260, my, 16)
    await sleep(350)
    await glide(page, mx + 260, my, 20)
    await sleep(350)
    await glide(page, mx, my, 14)
    for (let i = 0; i < 3; i++) {
      await page.mouse.down()
      await sleep(70)
      await page.mouse.up()
      await sleep(620)
    }
  }
  await sleep(700)

  await clickEl(page, page.locator('button:has-text("forge clay")'), 300)
  await page.waitForSelector(".trace[data-kind='clay']", { timeout: 30000 })
  await page.waitForSelector(".stats", { timeout: 30000 })
  await sleep(1600)

  await clickEl(page, page.locator('button:has-text("clay (")'), 900)
  await clickEl(page, page.locator('button:has-text("run in 1ms V8")').first(), 1600)
  await clickEl(page, page.locator('button:has-text("test: bash rm -rf /")'), 2400)
  await clickEl(page, page.locator('.overlay button:has-text("close")'), 500)

  const input = page.locator("#prompt")
  await clickEl(page, input, 150)
  await typeHuman(page, "Use your Linux hands to run `uname -a && jq --version`.")
  await sleep(220)
  await page.keyboard.press("Enter")
  await page.waitForSelector(".trace[data-kind='linux']", { timeout: 30000 })
  await page.waitForFunction(
    () => document.querySelectorAll(".stats").length >= 2,
    { timeout: 30000 }
  )
  await sleep(1500)

  await clickEl(page, page.locator('button:has-text("chorus (25)")'), 600)
  await clickEl(page, page.locator('button:has-text("wake 25 golems")'), 300)
  await page.waitForSelector('strong:has-text("25 / 25")', { timeout: 30000 })
  await sleep(3600)
  await clickEl(page, page.locator('.overlay button:has-text("close")'), 600)

  if (maskBox) {
    const mx = maskBox.x + maskBox.width / 2
    const my = maskBox.y + maskBox.height / 2
    await glide(page, mx, my, 16)
    for (let i = 0; i < 7; i++) {
      const broken = await page.locator('.room[data-shattered="true"]').count()
      if (broken > 0) break
      await page.mouse.down()
      await sleep(65)
      await page.mouse.up()
      await sleep(260)
    }
  }

  await page.waitForSelector(".card.dawn", { timeout: 15000 }).catch(() => {})
  await sleep(7400)

  const audioResult = await page.evaluate(async () => {
    const mr = window.__audioRecorder
    if (!mr) return null
    await new Promise((resolve) => {
      mr.onstop = resolve
      mr.stop()
    })
    const blob = new Blob(window.__audioChunks, { type: "audio/webm" })
    const buf = new Uint8Array(await blob.arrayBuffer())
    let binary = ""
    for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i])
    return {
      b64: btoa(binary),
      offsetMs: Math.round(window.__audioStartMs)
    }
  })

  const videoPath = await page.video().path()
  await context.close()
  await browser.close()

  const rawVideo = join(TMP_DIR, "raw.webm")
  renameSync(videoPath, rawVideo)

  const outMp4 = join(OUT_DIR, "demo.mp4")
  if (audioResult && audioResult.b64.length > 200) {
    const rawAudio = join(TMP_DIR, "audio.webm")
    writeFileSync(rawAudio, Buffer.from(audioResult.b64, "base64"))
    const delayMs = Math.max(0, audioResult.offsetMs)
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-i",
        rawVideo,
        "-i",
        rawAudio,
        "-filter_complex",
        `[1:a]adelay=${delayMs}|${delayMs},volume=1.6[aout]`,
        "-map",
        "0:v:0",
        "-map",
        "[aout]",
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-r",
        "30",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        "-shortest",
        outMp4
      ],
      { stdio: "inherit" }
    )
  } else {
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-i",
        rawVideo,
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-r",
        "30",
        "-movflags",
        "+faststart",
        outMp4
      ],
      { stdio: "inherit" }
    )
  }

  console.log(
    JSON.stringify({
      ok: true,
      outMp4,
      elapsedSec: Number(((Date.now() - navStart) / 1000).toFixed(1)),
      hasAudio: Boolean(audioResult && audioResult.b64.length > 200),
      audioOffsetMs: audioResult?.offsetMs ?? null
    })
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
