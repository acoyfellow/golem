import { createServer } from "node:http";
import { NodeHttpServer, NodeRuntime, NodeServices } from "@effect/platform-node";
import { Client, Registry } from "@rivetkit/effect";
import { Config, Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse, HttpStaticServer } from "effect/http";
import { Llm, LlmLive } from "./llm.ts";
import { Model, ModelLive } from "./model.ts";

const PublicEndpoint = Config.String("RIVET_PUBLIC_ENDPOINT");

/** The app's routes. The model's actor and the public endpoint are resolved once, when the server starts. */
const Routes = HttpRouter.use(
	Effect.fnUntraced(function* (router) {
		const model = yield* Model;
		const endpoint = yield* PublicEndpoint;
		const llm = (yield* Llm.client).getOrCreate([model.id]);

		// An OpenAI `baseURL` and `apiKey` for the model's actor. The key is a JWT that reaches
		// only that actor, so the admin token never leaves this process.
		yield* router.add(
			"POST",
			"/token",
			Effect.gen(function* () {
				const actorId = yield* llm.resolve;
				const { token, expiresAt } = yield* llm.issueToken({ expiresIn: 3600 });
				return yield* HttpServerResponse.json({
					model: model.id,
					modelName: model.name,
					baseURL: `${endpoint}/gateway/${actorId}/request/v1`,
					apiKey: token,
					expiresAt,
					contextSize: model.contextSize,
					maxTokens: model.maxTokens,
				});
			}),
		);

		// The web app's API: forwards chat completions to the actor from this server, so the page
		// needs no key and makes no cross-origin request.
		yield* router.add(
			"POST",
			"/v1/chat/completions",
			Effect.gen(function* () {
				const request = yield* HttpServerRequest.HttpServerRequest;
				const response = yield* llm.fetch("/v1/chat/completions", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: yield* request.text,
				});
				return HttpServerResponse.fromWeb(response);
			}),
		);

		yield* router.add("GET", "/health", Registry.health);
	}),
);

/** The web app, built into `dist/web` by `pnpm build`. */
const WebApp = HttpStaticServer.layer({ root: "dist/web", spa: true, mimeTypes: { wasm: "application/wasm" } });

// Signs in as admin to resolve actors and issue scoped tokens. Don't use `getGatewayUrl` on this
// client: it embeds the client's own token in the URL.
const AdminClient = Layer.unwrap(
	Effect.gen(function* () {
		return Client.layer({
			endpoint: yield* PublicEndpoint,
			token: Redacted.value(yield* Config.Redacted("RIVET_ADMIN_TOKEN")),
		});
	}),
);

const HttpServer = Layer.unwrap(
	Effect.gen(function* () {
		const port = yield* Config.Int("PORT").pipe(Config.withDefault(8080));
		return NodeHttpServer.layer(createServer, { port });
	}),
);

const AppServer = Layer.mergeAll(Routes, WebApp).pipe(
	HttpRouter.serve,
	Layer.provide([HttpServer, AdminClient, NodeServices.layer]),
);

Layer.mergeAll(Registry.serve(LlmLive), AppServer).pipe(
	Layer.provide(ModelLive),
	Layer.provide(Registry.layer({ runtime: "native", startServices: false })),
	Layer.launch,
	NodeRuntime.runMain,
);
