# cf4b → GGUF for a free-tier Rivet node

Source: [acoyfellow/cf4b-qwen3.5-4b-mlx-4bit](https://huggingface.co/acoyfellow/cf4b-qwen3.5-4b-mlx-4bit) (MLX 4-bit, 2.22 GB, arch `qwen3_5`). No GGUF is published.

| Step | Command | Output |
|---|---|---|
| 1. MLX 4-bit → MLX bf16 | `mlx_lm.convert --hf-path ./model --mlx-path ./bf16 -d --dtype bfloat16` | 7.9 GB |
| 2. Undo mlx_lm `sanitize()` (rename `language_model.model.*` → `model.language_model.*`, conv1d `moveaxis(1,2)`, RMSNorm weights −1, tokenizer class → `Qwen2TokenizerFast`) | `python scripts/mlx_to_hf.py bf16 hf` | HF layout |
| 3. HF → GGUF bf16 | `convert_hf_to_gguf.py hf --outtype bf16` (in `ghcr.io/ggml-org/llama.cpp:full`) | 8.4 GB |
| 4. bf16 → Q8_0 | `llama-quantize cf4b-bf16.gguf cf4b-Q8_0.gguf Q8_0` | 4.5 GB |
| 5. Importance matrix (40 × 512 tokens of code-heavy text in `calibration.txt`, not committed: any ~350 KB of TypeScript and Markdown docs works) | `llama-imatrix -m cf4b-Q8_0.gguf -f calibration.txt -c 512 --chunks 40 -ngl 0` | Q8_0 PPL 5.84 |
| 6. IQ2 for a 2 GB node | `llama-quantize --imatrix cf4b.imatrix.gguf --token-embedding-type q3_K --tensor-type attn_qkv_gate=iq2_xs cf4b-bf16.gguf cf4b-IQ2.gguf IQ2_XXS` | 1.24 GB |

Sizes tried (the free node has ~1.48 GB free):

| Variant | Size |
|---|---:|
| IQ2_XS | 1.61 GB |
| IQ2_XXS + q3_K embeddings | 1.37 GB (`attn_qkv_gate` stays Q4_K: 405 MiB) |
| **IQ2_XXS + q3_K embeddings + `attn_qkv_gate` IQ2_XS** | **1.24 GB** (shipped) |

Quality: the shipped IQ2 file is much worse than the MLX 4-bit model. On "minimal wrangler.jsonc with a KV binding CACHE" it answered `"kv": "CACHE"` and repeated until max tokens; the MLX model answered `kv_namespaces` correctly. Q8_0 perplexity (5.84) shows the conversion itself is sound; the loss is from 2-bit quantization. A usable cf4b needs a ≥4 GB node (Q4_K_M ≈ 2.7 GB).
