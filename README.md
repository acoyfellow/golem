<p align="center">
  <img src="media/golem.svg" alt="" width="96" height="96">
</p>

<h1 align="center">Golem</h1>

<p align="center">A language model that lives inside a Rivet Actor.</p>

Golem runs a small language model in a [Rivet Actor](https://rivet.dev) on a free-tier Rivet Cloud node, served through an OpenAI-compatible API. The web app talks to it through [fx](https://fx.sh), Vercel Labs' agent harness, and a small CLI talks to it directly.

The model is [Qwen3.5-0.8B](https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF) by Qwen at 4 bits, 0.53 GB on disk. It runs on the node's CPU with [node-llama-cpp](https://node-llama-cpp.withcat.ai). The server and the [Effect UI](https://ui.effect.website/) web app are written with Effect and the RivetKit [Effect SDK](https://rivet.dev/actors/docs/clients/effect).

![An API client asks the app's /token route for a key; the web app instead calls the app's /v1 proxy, which forwards to the Llm actor from the server. The route resolves the model's Llm actor and has the Rivet control plane issue a JWT scoped to that one actor. The client then sends OpenAI chat completion requests with that JWT to the Rivet gateway, which checks it and forwards the request to the Llm actor. The actor runs one generation at a time on the model, which node-llama-cpp loads once per node, and streams tokens back. The node downloads the model from Hugging Face when it starts.](media/architecture.svg)

## How to use it

- **Web app:** open `https://<cluster>.onrivet.dev`. fx runs in the page as WebAssembly (Chrome or Edge 137+).
- **CLI:** `LLM_ACTOR_URL=https://<cluster>.onrivet.dev pnpm golem` to chat, or `pnpm golem "Why is pi irrational?"` to ask once.
- **Any OpenAI client:** `POST /token` returns a `baseURL` and an `apiKey` (a one-hour JWT for the model's actor).

## How it works

1. `POST /token` resolves the `Llm` actor and issues a JWT that can reach only that actor. The admin token never leaves the server.
2. The client calls the Rivet gateway with the JWT. The gateway checks it and forwards the request to the actor's raw HTTP handler. The web app calls the server's `/v1` proxy instead, so the page holds no key.
3. The actor runs one generation at a time and streams Server-Sent Events back.

What makes it work on a 2-vCPU node:

- **One model per process**, shared by every actor on the node.
- **Every vCPU.** `node-llama-cpp` defaults to one thread on this node; using both makes generation about 6× faster.
- **8-bit KV cache**, so an 8,192-token context fits next to the model.
- **Prefix reuse.** When a prompt extends the last one, only the new part is read.
- **Tool calls** become grammar-constrained function calls, so arguments are always valid.

## The model

![Bar chart of generation speed on a free-tier Rivet node. Qwen3.5 0.8B at Q4_K_M, 0.53 GB: first token in 2.3 seconds and 12.1 tokens per second. Qwen3.5 2B at IQ4_XS, 1.17 GB: first token in 10.8 seconds and 0.1 tokens per second. Ternary Bonsai 2 4B at Q2_0, 1.21 GB: first token in 28.1 seconds and 0.09 tokens per second.](media/speed.svg)

A free-tier node has 2 GB of RAM. Models near 1.2 GB load, but under load the node pages their weights out and reads them from disk again for every token, so they slow to about 0.1 tokens per second. Qwen3.5-0.8B stays in memory and streams at about 12 tokens per second.

The node downloads the model from Hugging Face on first start, so the Docker image holds only the runtime. To serve another GGUF, set `MODEL` and `MODEL_ID` on the pool.

## Run locally

Requires Node.js 24+, pnpm and about 2 GB of free memory.

```sh
pnpm install
cp .env.example .env
pnpm build          # web app
pnpm dev            # http://localhost:8080
pnpm golem
```

## Deploy to Rivet Cloud

```sh
pnpm exec rivet login
pnpm exec rivet link --org <org> --cluster <cluster>
pnpm exec rivet cluster secret set RIVET_ADMIN_TOKEN
pnpm exec rivet cluster env set --env RIVET_PUBLIC_ENDPOINT=https://<cluster>-api.onrivet.dev --secret RIVET_ADMIN_TOKEN
pnpm cloud:deploy
```

| Variable                | Use                                                         |
| ----------------------- | ----------------------------------------------------------- |
| `MODEL`, `MODEL_ID`     | GGUF path or `hf:<user>/<repo>/<file>.gguf`, and its name   |
| `CONTEXT_SIZE`          | Context length in tokens. Default `8192`.                   |
| `MAX_TOKENS`            | Reply length when a request sets none. Default `1024`.      |
| `MAX_PROMPT_TOKENS`     | New prompt tokens one request may make the node read. Default `1536`. |
| `RIVET_PUBLIC_ENDPOINT` | Public Rivet endpoint for `baseURL` and tokens              |
| `RIVET_ADMIN_TOKEN`     | Issues the scoped tokens. Keep it in a cluster secret.      |

> [!WARNING]
> `/token` and `/v1/chat/completions` have no auth. Anyone with the URL can use the model.

## Limits

- One generation at a time per node. At most 10 requests wait or run at once, and a request still unfinished after 5 minutes is dropped with a `503`.
- A request whose new prompt exceeds `MAX_PROMPT_TOKENS` gets a `413` before the node reads it.
- Long prompts are slow on 2 vCPUs.
- The context is 8,192 tokens.

## License

MIT
