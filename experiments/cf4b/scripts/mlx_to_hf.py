# Undo mlx_lm qwen3_5 sanitize() so llama.cpp's HF converter can read the weights.
import json, shutil, sys
from pathlib import Path
import mlx.core as mx

src, dst = Path(sys.argv[1]), Path(sys.argv[2])
dst.mkdir(exist_ok=True)
NORMS = (".input_layernorm.weight", ".post_attention_layernorm.weight", "model.norm.weight", ".q_norm.weight", ".k_norm.weight")
index = json.load(open(src / "model.safetensors.index.json"))
new_map = {}
for shard in sorted(set(index["weight_map"].values())):
    out = {}
    for k, v in mx.load(str(src / shard)).items():
        if "conv1d.weight" in k and v.ndim == 3 and v.shape[-1] == 1:
            v = v.moveaxis(1, 2)
        if any(k.endswith(s) for s in NORMS) and v.ndim == 1:
            v = (v.astype(mx.float32) - 1.0).astype(v.dtype)
        if k.startswith("language_model.model."):
            k = "model.language_model." + k[len("language_model.model."):]
        elif k.startswith("language_model."):
            k = k[len("language_model."):]
        out[k] = v
        new_map[k] = shard
    mx.save_safetensors(str(dst / shard), out, metadata={"format": "pt"})
    print("wrote", shard, len(out))
json.dump({"metadata": {}, "weight_map": new_map}, open(dst / "model.safetensors.index.json", "w"))
cfg = json.load(open(src / "config.json"))
for k in ("quantization", "quantization_config"):
    cfg.pop(k, None)
json.dump(cfg, open(dst / "config.json", "w"), indent=2)
for f in ("tokenizer.json", "tokenizer_config.json", "chat_template.jinja"):
    shutil.copy(src / f, dst / f)
# llama.cpp's converter loads the tokenizer with transformers, which may not know this class yet.
tok = json.load(open(dst / "tokenizer_config.json"))
tok["tokenizer_class"] = "Qwen2TokenizerFast"
json.dump(tok, open(dst / "tokenizer_config.json", "w"), indent=2)
print("lm_head present:", "lm_head.weight" in new_map, "tie:", cfg.get("tie_word_embeddings"))
