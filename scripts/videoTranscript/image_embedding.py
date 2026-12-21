"""Encode sampled images and search queries in the same local SigLIP2 space."""

import json
import os
import sys
import time
from pathlib import Path

import numpy as np


def normalize(vector):
    vector = np.asarray(vector, dtype=np.float32)
    norm = np.linalg.norm(vector)
    if vector.shape != (768,) or not np.isfinite(norm) or norm <= 0:
        raise ValueError("Invalid SigLIP2 embedding")
    return (vector / norm).tolist()


def load_session(root, kind):
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    filename = root / "onnx" / f"{kind}_model_fp16.onnx"
    return ort.InferenceSession(str(filename), sess_options=options, providers=["CPUExecutionProvider"])


def image_encoder(root):
    import av

    session = load_session(root, "vision")

    def encode(path):
        with av.open(str(path)) as media:
            frame = next(media.decode(video=0))
            rgb = frame.to_ndarray(width=224, height=224, format="rgb24", interpolation="BILINEAR")
        pixels = rgb.astype(np.float32).transpose(2, 0, 1) / 127.5 - 1
        result = session.run(["pooler_output"], {"pixel_values": pixels[None]})
        return normalize(result[0][0])

    return encode


def query_encoder(root):
    from tokenizers import Tokenizer

    tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=64)
    tokenizer.enable_padding(length=64, pad_id=0, pad_token="<pad>")
    session = load_session(root, "text")

    def encode(query):
        tokens = tokenizer.encode(query.strip().lower()).ids
        result = session.run(["pooler_output"], {"input_ids": np.array([tokens], dtype=np.int64)})
        return normalize(result[0][0])

    return encode


def serve_queries(root, source, output):
    encode = query_encoder(root)
    for line in source:
        print(json.dumps(encode(json.loads(line))), file=output, flush=True)


def attach_embeddings(rows, directory, root, deadline):
    if not rows:
        return
    missing = False
    try:
        if deadline - time.monotonic() < 5:
            raise TimeoutError()
        encode = image_encoder(root)
        for row in rows:
            if time.monotonic() >= deadline:
                raise TimeoutError()
            try:
                row["embedding"] = encode(directory / f"{row['start']:06d}.jpg")
            except (OSError, StopIteration, ValueError):
                missing = True
    except Exception:
        # The optional runtime has its own native exception types. Keep usable captions.
        missing = True
    if missing:
        print("VIDEO_IMAGE_EMBEDDING_PARTIAL", file=sys.stderr)


if __name__ == "__main__":
    root = Path(sys.argv[1])
    if os.getenv("VIDEO_FRAME_QUERY_PROTOCOL") == "jsonl":
        serve_queries(root, sys.stdin, sys.stdout)
    else:
        print(json.dumps(query_encoder(root)(sys.stdin.read(2048))))
