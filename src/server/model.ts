import { Config, Context, Effect, Layer } from "effect";
import { getLlama, type LlamaModel, resolveModelFile } from "node-llama-cpp";

/** The GGUF model this node serves. Loaded once per process and shared by every actor on it. */
export class Model extends Context.Service<
	Model,
	{
		readonly id: string;
		/** How people should read the model's name, with its lab: "Qwen3.5 0.8B by Qwen". */
		readonly name: string;
		readonly contextSize: number;
		/** Reply length when a request does not set `max_tokens`. */
		readonly maxTokens: number;
		/** Most new prompt tokens one request may make the node read. Reading is slow on a small CPU. */
		readonly maxPromptTokens: number;
		readonly weights: LlamaModel;
	}
>()("Model") {}

export const ModelLive = Layer.effect(
	Model,
	Effect.gen(function* () {
		const id = yield* Config.String("MODEL_ID");
		const name = yield* Config.String("MODEL_NAME").pipe(Config.withDefault(id));
		// A local path, or `hf:<user>/<repo>/<file>.gguf`, downloaded to `models/` on first start.
		const uri = yield* Config.String("MODEL");
		const contextSize = yield* Config.Int("CONTEXT_SIZE").pipe(Config.withDefault(8192));
		const maxTokens = yield* Config.Int("MAX_TOKENS").pipe(Config.withDefault(1024));
		const maxPromptTokens = yield* Config.Int("MAX_PROMPT_TOKENS").pipe(Config.withDefault(1536));

		const path = yield* Effect.promise(() => resolveModelFile(uri, { directory: "models", cli: false }));
		const weights = yield* Effect.acquireRelease(
			Effect.promise(async () => (await getLlama()).loadModel({ modelPath: path })),
			(weights) => Effect.promise(() => weights.dispose()),
		);
		yield* Effect.log(`Loaded ${id} from ${path}`);

		return Model.of({ id, name, contextSize, maxTokens, maxPromptTokens, weights });
	}),
);
