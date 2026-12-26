"""Index speech, screen text and optional visual descriptions from one MPEG-TS recording on Apple silicon."""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import tempfile
import uuid
from pathlib import Path

from frame_text import frame_lines, restore_table_rows


def transcribe_windows(audio, infer, seconds=120):
    import numpy as np

    rows = []
    buffer = bytearray(seconds * 16000 * 4)
    offset = 0
    while count := audio.readinto(buffer):
        samples = np.frombuffer(buffer, dtype="<f4", count=count // 4)
        limit = offset + len(samples) / 16000
        for row in infer(samples)["segments"]:
            start = max(offset + row["start"], rows[-1]["end"] if rows else offset, offset)
            end = min(offset + row["end"], limit)
            text = row["text"].strip()
            if text and start < end:
                rows.append({"start": start, "end": end, "text": text})
        offset = limit
    return rows


def transcribe(source, model):
    import mlx_whisper

    if not model.is_dir():
        raise FileNotFoundError("Install the Whisper model locally first")

    def infer(samples):
        return mlx_whisper.transcribe(
            samples, path_or_hf_repo=str(model), verbose=None,
            condition_on_previous_text=False,
        )

    command = video_input(source) + [
        "-map", "0:a:0", "-ac", "1", "-ar", "16000",
        "-t", "7201", "-f", "f32le", "-",
    ]
    # Keep FFmpeg's timeout independent of inference and bound the resident PCM buffer.
    with tempfile.TemporaryFile(dir=source.parent) as audio:
        subprocess.run(command, stdout=audio, check=True, timeout=90)
        if not 0 < audio.tell() <= 7200 * 16000 * 4:
            raise ValueError("Expected an audio track up to two hours long")
        audio.seek(0)
        return transcribe_windows(audio, infer)


def merge_frames(utterances, frames, duration=float("inf")):
    """Keep half-open speech intervals intact and retain screen-only evidence in gaps."""
    rows = [dict(item) for item in utterances]
    visual = []
    index = 0
    for second, lines in restore_table_rows(frames):
        if second >= duration:
            break
        while index < len(rows) and rows[index]["end"] <= second:
            index += 1
        current = rows[index] if index < len(rows) else None
        if current and current["start"] <= second:
            target = current
        else:
            end = min(second + 5, current["start"] if current else duration, duration)
            target = {"start": second, "end": end, "text": ""}
        terms = list(filter(None, target.get("ocr", "").split(" · ")))
        for line in lines:
            term = " ".join(line.replace("\x00", "").split())
            if (term not in terms and 2 <= len(term) <= 180
                    and any(char.isalpha() for char in term)):
                terms.append(term)
        if terms:
            selected = []
            for term in sorted(terms, key=lambda item: not item.startswith("[Row] ")):
                if len(" · ".join([*selected, term])) <= 260:
                    selected.append(term)
            target["ocr"] = " · ".join(selected)
            if target is not current:
                if visual and visual[-1]["end"] > second:
                    visual[-1]["end"] = second
                visual.append(target)
    return sorted(rows + visual, key=lambda item: item["start"])


def video_input(source):
    import imageio_ffmpeg

    return [
        imageio_ffmpeg.get_ffmpeg_exe(), "-nostdin", "-v", "error",
        "-protocol_whitelist", "file", "-f", "mpegts", "-i", str(source),
    ]


def extract_frames(source, directory, duration):
    limit = 1800
    # Resample to a one-second clock before scene detection. Output names are playback seconds.
    # Release the frame budget over playback time. Sparse sections leave room for later cuts.
    filters = (
        "fps=1:round=up,scale='min(1280,iw)':-2,"
        "select='isnan(prev_selected_t)+gte(t-prev_selected_t,5)+"
        f"gt(scene,0.14)*lte(selected_n*{duration},t*{limit})'"
    )
    subprocess.run(video_input(source) + [
        "-an", "-vf", filters, "-frames:v", str(limit), "-fps_mode", "vfr",
        "-enc_time_base", "1:1", "-frame_pts", "1", "-q:v", "3",
        str(Path(directory) / "%06d.jpg"),
    ], check=True, timeout=85)


def recognize(executable, directory, timeout):
    try:
        output = subprocess.check_output([str(executable), directory], timeout=timeout)
    except (subprocess.TimeoutExpired, subprocess.CalledProcessError) as error:
        # The last row may contain an incomplete UTF-8 character or JSON value.
        print("VIDEO_OCR_PARTIAL", file=sys.stderr)
        output = (error.output or b"").rpartition(b"\n")[0]
    for row in output.splitlines():
        second, data = row.split(b" ", 1)
        result = json.loads(data)
        # Older compiled adapters returned an array of strings.
        lines = result if isinstance(result, list) else frame_lines(result["primary"], result["latin"])
        if lines:
            yield int(second), lines


def collect_frames(directory, reader, timeout):
    frames = []
    try:
        frames.extend(recognize(reader, str(directory), timeout))
    except (subprocess.SubprocessError, OSError, ValueError):
        # Speech can still be indexed when the optional Vision process fails.
        print("VIDEO_OCR_PARTIAL", file=sys.stderr)
    return frames


def process_frames(source, reader, duration, vision_deadline, image_model=None):
    import tempfile

    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="frames-", dir=source.parent) as directory:
        try:
            extract_frames(source, directory, duration)
        except (subprocess.SubprocessError, OSError, ValueError):
            if reader.is_file():
                print("VIDEO_OCR_PARTIAL", file=sys.stderr)
            if vision_deadline:
                print("VIDEO_VISION_PARTIAL", file=sys.stderr)
            return [], []
        remaining = 240 - (time.monotonic() - started)
        frames = collect_frames(directory, reader, remaining) if reader.is_file() else []
        captions = []
        if vision_deadline:
            from visual import collect_captions

            captions = collect_captions(Path(directory), duration, vision_deadline)
            if captions and image_model:
                from image_embedding import attach_embeddings

                attach_embeddings(captions, Path(directory), image_model, vision_deadline)
        return frames, captions


def make_preview(source):
    # Chromium needs a seekable MP4 container. Copy the H.264 and AAC streams unchanged.
    subprocess.run(video_input(source) + [
        "-map", "0:v:0", "-map", "0:a:0?", "-c", "copy", "-movflags", "+faststart",
        # Give identical re-uploads distinct ETags for conditional cleanup.
        "-metadata", f"comment={uuid.uuid4()}",
        "-n", str(source.with_suffix(".preview.mp4")),
    ], check=True, timeout=60)


def prepare(source, root, *, vision=False, image_embeddings=False):
    from concurrent.futures import ThreadPoolExecutor

    # Leave time for the preview upload before the server stops the adapter.
    deadline = time.monotonic() + 250 if vision else None
    with source.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    reviewed = root / "ready" / f"{digest}.json"
    reader = root / "frameText"
    import av

    make_preview(source)
    with av.open(str(source.with_suffix(".preview.mp4"))) as media:
        duration = media.duration / av.time_base
        has_audio = bool(media.streams.audio)
    if not 0 < duration <= 7200:
        raise ValueError("Expected a recording up to two hours long")
    with ThreadPoolExecutor(max_workers=1) as pool:
        job = None
        if reader.is_file() or vision:
            job = pool.submit(
                process_frames, source, reader, duration, deadline,
                root / "siglip2" if image_embeddings else None,
            )
        if reviewed.is_file():
            speech = json.loads(reviewed.read_text(encoding="utf-8"))
        elif has_audio:
            speech = transcribe(source, root / "whisper")
        else:
            speech = []
        if not job:
            return speech
        frames, captions = job.result()
        segments = merge_frames(speech, frames, duration)
        return {"segments": segments, "frames": captions} if captions else segments


if __name__ == "__main__":
    os.environ["HF_HUB_OFFLINE"] = "1"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("root", type=Path)
    parser.add_argument("--vision", action="store_true", help="Describe frames with local Ollama")
    parser.add_argument("--image-embeddings", action="store_true", help="Index the described frames with SigLIP2")
    args = parser.parse_args()
    if args.image_embeddings and not args.vision:
        parser.error("--image-embeddings requires --vision")
    data = prepare(args.source, args.root, vision=args.vision, image_embeddings=args.image_embeddings)
    print(json.dumps(data, ensure_ascii=False))
