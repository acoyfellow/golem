# LLM inside unkernel (Linux-in-Wasm): measured

Host: MacBook arm64, 10 cores, 16 GB. Node v26.13.1. unkernel 0.3.0-261129-61519ce, Alpine v3.24, guest kernel 7.3.4+ aarch64.
Model: SmolLM2-135M-Instruct Q4_K_M (99 MiB). Guest: llama.cpp from `apk add llama.cpp llama.cpp-cpu` (build 9564).

| Setup | Prompt t/s (pp32) | Gen t/s | Source |
|---|---:|---:|---|
| unkernel, cpus=1, jit on | 6.88 | 1.97 | results/cpus1.txt (llama-bench) |
| unkernel, cpus=4, jit on | 8.96 | 4.99 | results/cpus4.txt (llama-bench) |
| native CPU, 1 thread | – | 224.0 | native-bench.ts (node-llama-cpp) |
| native CPU, 4 threads | – | 333.3 | native-bench.ts |
| native Metal | – | 196.9 | native-bench.ts |

- Boot: 0.48 s (cpus=1), 1.90 s (cpus=4). `apk add llama.cpp` each boot: 65–129 s (no persistent disk attached).
- Guest net (`directBackend()`) and host mounts (`mounts: {"/models": nodeFs(dir)}`) both work.
- Gap: ~114x slower (1 CPU), ~67x slower (4 CPU) than native. A 0.8B model would be ~6x slower again.

Verdict: do not run the LLM inside the guest. Run inference natively in the actor's process; use unkernel/agentOS only for the sandbox (tools the LLM calls).
Repro: `node bench.mjs --cpus 4` and `node native-bench.ts cpu 1`.
