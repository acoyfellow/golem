FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.18.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Builds the web app into dist/web.
FROM base AS web
RUN pnpm install --frozen-lockfile
COPY src ./src
RUN pnpm build

FROM base
# Actor nodes use the cluster's engine and services, so drop the local engine and services
# binaries, and TypeScript (a peer of node-llama-cpp). The store is removed in the same layer.
RUN pnpm install --frozen-lockfile --prod --store-dir /tmp/pnpm-store \
	&& rm -rf /tmp/pnpm-store /root/.cache \
		node_modules/.pnpm/@rivetkit+engine-cli-* \
		node_modules/.pnpm/@rivet-dev+services-* \
		node_modules/.pnpm/typescript@* node_modules/.pnpm/@typescript+*
COPY src ./src
COPY --from=web /app/dist/web ./dist/web

# Qwen3.5-0.8B at Q4_K_M: 0.53 GB, stays in RAM on a free-tier node (2 GB). Models near 1.2 GB
# get paged out under load there. The node downloads the model from Hugging Face on start, so the
# image stays small. Set MODEL and MODEL_ID on the pool to change it.
ENV MODEL=hf:unsloth/Qwen3.5-0.8B-GGUF/Qwen3.5-0.8B-Q4_K_M.gguf \
	MODEL_ID=qwen3.5-0.8b \
	MODEL_NAME="Qwen3.5 0.8B by Qwen" \
	CONTEXT_SIZE=8192 \
	NODE_ENV=production
CMD ["node", "src/server/main.ts"]
