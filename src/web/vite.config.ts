import { defineConfig } from "vite";

/** The app server, which `pnpm dev:web` proxies the API to. */
const APP_SERVER = process.env.APP_SERVER ?? "http://127.0.0.1:8080";

export default defineConfig({
	root: import.meta.dirname,
	build: { outDir: "../../dist/web", emptyOutDir: true },
	server: { port: 5173, proxy: { "/v1": APP_SERVER, "/token": APP_SERVER } },
});
