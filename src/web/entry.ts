import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer } from "effect";
import { App } from "./app.ts";
import { awaken } from "./presence.ts";

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root");

awaken();
Layer.launch(BrowserHost.mount(App, Effect.succeed({}), root)).pipe(Effect.runFork);
