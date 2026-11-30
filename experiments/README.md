# Experiments

Two paths the demo did not take, with the measurements that ruled them out.

## An LLM inside Linux in Wasm

![Grouped bar chart of tokens per second. With 1 CPU, native llama.cpp makes 224 tokens per second and llama.cpp inside unkernel makes 1.97, 114 times slower. With 4 CPUs, native makes 333 and unkernel 4.99, 67 times slower.](unkernel/unkernel.svg)

[unkernel](https://docs.unkernel.dev) runs Linux compiled to WebAssembly. The kernel runs at Wasm speed, but user programs run on an emulated aarch64 CPU with a software MMU. `llama.cpp` is almost all vector math on user memory, so it runs 67–114× slower than native. Commands and raw results are in [`unkernel/FINDINGS.md`](unkernel/FINDINGS.md).

## cf4b on a free tier 2 GB node

[cf4b](https://huggingface.co/acoyfellow/cf4b-qwen3.5-4b-mlx-4bit) is a Qwen3.5-4B fine-tune for Cloudflare Workers, published only as MLX weights. [`cf4b/NOTES.md`](cf4b/NOTES.md) converts it to GGUF. Only a 2-bit build fits a free tier 2 GB node, and its output is poor, which is why the demo uses a ternary model.
