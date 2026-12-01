<p align="center">
  <img src="media/golem.svg" alt="" width="96" height="96">
</p>

<h1 align="center">Golem</h1>

<p align="center">A golem on Cloudflare: SQLite Durable Object, Workers AI GPU, 1ms Dynamic Worker clay, 16.6 KB INT8 Sundog Warden, and Spore Linux.</p>

Forked from [`eersnington/rivet-golem`](https://github.com/eersnington/rivet-golem) — built on Sree's wonderful dark room, pointer-tracking clay eyes, shatter physics, modal sound design, and Effect UI, exploring what changes when generative inference runs on shared edge GPUs while state, a 16.6 KB neural guardrail, and V8 isolates live inside Durable Objects.

**Live:** [golem.customer0.dev](https://golem.customer0.dev)

## What changed in this fork

| Dimension | Original single-node CPU actor | This fork (`golem` on Cloudflare) |
|---|---|---|
| **Concurrency** | `Semaphore.make(1)` — 1 request at a time, queue > 10 returns `503` | Every visitor gets an isolated SQLite `GolemDO` + **Chorus** wakes **25 DOs at once** |
| **Model & speed** | `Qwen3.5-0.8B` Q4 on 2 vCPUs (`12.1 tok/s`, `2.3s` TTFT; 4B collapses to `0.1 tok/s`) | `Llama 3.3 70B FP8` on Workers AI GPUs across the edge |
| **Idle & cold start** | Warm 2 GB RAM node, `530 MB` Hugging Face download on first boot | Hibernates to `$0` idle, `0 MB` cold-start model download |
| **What lives *inside* the actor** | Generative LLM fighting swap | Persistent SQLite memory + **16.6 KB INT8 Sundog Warden** (`~5 µs`, `0` floats, 32-byte `h[32]`) |
| **Self-rewriting clay** | `supportsToolUse: false` | **`forge_clay` / `invoke_clay`**: writes ES modules, executes in **1ms zero-egress V8 isolates** (`worker_loaders`), persists skills in DO SQLite |
| **Hands** | None | **`linux_exec`**: real persistent Linux 7.3 `aarch64` WASM VM via [spore.customer0.dev](https://spore.customer0.dev) (`0` container-seconds) |

## Endpoints

- `GET /` — Effect 4 + `@effect/ui` room (`?golem=<id>` isolates your Durable Object)
- `GET /api/state?golem=<id>` — persistent turns, forged clay skills, and Warden `h[32]` audit log
- `POST /api/chat?golem=<id>` — SSE agent stream with `forge_clay`, `invoke_clay`, `linux_exec`, and live Sundog Warden traces
- `POST /api/chorus` — wakes 25 independent `GolemDO` instances in parallel and multiplexes all 25 GPU streams
- `POST /v1/chat/completions`, `GET /v1/models`, `POST /token` — OpenAI-compatible API backed by `GolemDO` + Workers AI

## Develop & deploy

```sh
npm install
npm run typecheck
npm test
npm run build
cp deploy/example.conf deploy/customer0.conf
bash scripts/deploy.sh deploy/customer0.conf
```

## License

MIT
