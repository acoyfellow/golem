// A barebones terminal client for Golem.
//   pnpm golem                              chat
//   pnpm golem "Why is pi irrational?"      ask once
// Set LLM_ACTOR_URL to use a deployed Golem (default http://localhost:8080).
import { createInterface } from "node:readline";

interface Message {
	role: "user" | "assistant";
	content: string;
}

const url = process.env.LLM_ACTOR_URL ?? "http://localhost:8080";

const token = await fetch(`${url}/token`, { method: "POST" }).catch(() => undefined);
if (!token?.ok) {
	console.error(`Could not get a key from ${url}/token.`);
	process.exit(1);
}
const { baseURL, apiKey, modelName } = (await token.json()) as { baseURL: string; apiKey: string; modelName: string };

/** Streams the reply to `messages` to stdout and returns it. */
async function reply(messages: ReadonlyArray<Message>): Promise<string> {
	const response = await fetch(`${baseURL}/chat/completions`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
		body: JSON.stringify({ stream: true, messages }),
	});
	if (!response.ok || response.body === null) throw new Error(`The model answered ${response.status}.`);

	let text = "";
	let pending = "";
	for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
		const lines = (pending + chunk).split("\n");
		pending = lines.pop() ?? "";
		for (const line of lines) {
			if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
			const event = JSON.parse(line.slice("data: ".length));
			if (event.error) throw new Error(event.error.message);
			const delta: string = event.choices?.[0]?.delta?.content ?? "";
			process.stdout.write(delta);
			text += delta;
		}
	}
	process.stdout.write("\n");
	return text;
}

const question = process.argv.slice(2).join(" ");
if (question !== "") {
	await reply([{ role: "user", content: question }]);
	process.exit(0);
}

console.log(`Golem · ${modelName} · ${url}. Ctrl+D quits.`);
const messages: Message[] = [];
const input = createInterface({ input: process.stdin, output: process.stdout, prompt: "\n› " });
let isClosed = false;
input.on("close", () => (isClosed = true));
input.prompt();
for await (const line of input) {
	const content = line.trim();
	if (content !== "") {
		messages.push({ role: "user", content });
		try {
			messages.push({ role: "assistant", content: await reply(messages) });
		} catch (error) {
			messages.pop();
			console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (!isClosed) input.prompt();
}
