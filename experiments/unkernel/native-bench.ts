// Same model as the unkernel run, on the host via node-llama-cpp. Usage: node native-bench.ts <cpu|metal> <threads>
import { getLlama, LlamaCompletion } from "node-llama-cpp";
const [mode = "cpu", threads = "1"] = process.argv.slice(2);
const llama = await getLlama({ gpu: mode === "metal" ? "metal" : false });
const model = await llama.loadModel({ modelPath: new URL("../../models/SmolLM2-135M-Instruct-Q4_K_M.gguf", import.meta.url).pathname });
const ctx = await model.createContext({ contextSize: 512, threads: Number(threads) });
const completion = new LlamaCompletion({ contextSequence: ctx.getSequence() });
let n = 0; const t0 = performance.now(); let tFirst = 0;
await completion.generateCompletion("The history of the Linux kernel begins in 1991 when", {
  maxTokens: 64, temperature: 0, onToken: (t) => { if (!n) tFirst = performance.now(); n += t.length; },
});
const gen = (performance.now() - tFirst) / 1000;
console.log(`${mode} threads=${threads}: ${n} tokens, gen ${((n - 1) / gen).toFixed(1)} tok/s, first token ${(tFirst - t0).toFixed(0)} ms`);
process.exit(0);
