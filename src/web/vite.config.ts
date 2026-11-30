import { defineConfig } from "vite";

/** The app server the dev page proxies its API to: local by default, or a deployed one. */
const APP_SERVER = process.env.APP_SERVER ?? "http://127.0.0.1:8080";
const proxy = { target: APP_SERVER, changeOrigin: true };

export default defineConfig({
	root: import.meta.dirname,
	build: { outDir: "../../dist/web", emptyOutDir: true },
	server: { port: 5173, proxy: { "/v1": proxy, "/token": proxy } },
});
