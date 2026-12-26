# Index MPEG-TS lectures locally

This opt-in adapter indexes speech and visible text from uploaded `.ts` files
with MIME type `video/mp2t`. The server checks three MPEG-TS sync bytes before
it runs the adapter. TypeScript source files still use the document parser
and its size limit.

## Configure Apple silicon

Install Python 3.12 and the Swift command-line tools. Keep the data directory
private and outside the web root. From the repository root, run the following
commands. Change the paths to match the server account.

```sh
umask 077
DATA="$HOME/.local/share/lobehub-video"
mkdir -p "$DATA"
python3.12 -m venv "$DATA/venv"
"$DATA/venv/bin/python" -m pip install av imageio-ffmpeg mlx-whisper numpy
swiftc -O scripts/videoTranscript/frameText.swift -o "$DATA/frameText"
```

Place a complete local MLX Whisper model in `$DATA/whisper`. Create a launcher
at `$DATA/run` with absolute paths. Make it executable with `chmod 700 "$DATA/run"`.
The server passes a private temporary file path as the only argument.

```sh
#!/bin/sh
set -eu
umask 077
exec /path/to/data/venv/bin/python -B /path/to/repo/scripts/videoTranscript/transcribe.py "$1" /path/to/data
```

Set the command in the server environment and restart the server. Configure
the same embedding model for indexing and queries. For a new local index
with BGE-M3 already installed in Ollama, use these settings.

```dotenv
VIDEO_TRANSCRIPTION_COMMAND=/path/to/data/run
OLLAMA_PROXY_URL=http://127.0.0.1:11434
DEFAULT_FILES_CONFIG=embedding_model=ollama/bge-m3
```

Changing an embedding model requires a new index. Existing files do not change
until parsed again. Reprocessing replaces the transcript and active chunks in
one transaction. Previous chat references retain their original text and times.
A failed parse keeps the previous index. Embedding runs as a separate task.

## Optional local frame descriptions

Install the vision model in the local Ollama instance. Start Ollama on
`127.0.0.1:11434` under the server account.

```sh
ollama pull qwen3-vl:4b-instruct
```

Append `--vision` after the data directory argument in the launcher. This flag
is off by default. It does not require the Swift OCR executable. The adapter
sends individual JPEGs only to the loopback endpoint and does not follow
redirects. Use a local model and keep the Ollama server private.

The adapter reuses the temporary OCR samples, discards low-contrast frames
and selects up to 24 distinct scenes by comparing small RGB thumbnails.
It processes the most distinct scenes first. Each model request has a timeout
of at most 25 seconds. The adapter stops requesting descriptions 250 seconds
after processing starts. If Ollama is unavailable, completed descriptions,
speech and OCR remain usable. The server logs a warning for partial results.

Each description starts with `Visual:` and covers the sampled second. The
adapter requests Simplified Chinese. The same text embedding model and keyword
search index these descriptions. Treat them as estimates of appearance, color
and layout. They can miss short scenes and misidentify objects. A still cannot
establish motion or event order. Use the timed citation to check the image.
Removing the flag disables future requests. Reprocess a file to change its index.

## Optional native image retrieval

This adds an independent 768-dimensional image index to the described frames.
Use the standard database migration workflow to create `video_frame_embeddings`.
Keep the 1,024-dimensional text model configured. The image encoder reads the
original sampled JPEG directly. The server sets `VIDEO_FRAME_QUERY_PROTOCOL=jsonl` and sends one JSON string per line. The worker loads the text model once and flushes one vector per line. Each server process accepts four outstanding requests with a five-second deadline and stops the worker after 30 idle seconds. Update the query adapter with the server.

Whisper reads two-minute windows from a temporary PCM file (up to 440 MiB per job). Segment timestamps are clipped to each window and mapped to the source timeline. Words at window boundaries may be split.

Install the local runtime and the matching ONNX checkpoint. These commands
assume the virtual environment from the first section.

```sh
"$DATA/venv/bin/python" -m pip install onnxruntime==1.32.0 tokenizers==0.22.2
"$DATA/venv/bin/hf" download onnx-community/siglip2-base-patch16-224-ONNX \
  --revision dedd1e35000301332db9d8d769b3c0f9d5af72ad \
  --local-dir "$DATA/siglip2" tokenizer.json \
  onnx/vision_model_fp16.onnx onnx/text_model_fp16.onnx
```

Append `--image-embeddings` after `--vision` in the transcription launcher.
Create a second launcher at `$DATA/frame-query` and set its mode to 700.

```sh
#!/bin/sh
set -eu
umask 077
exec /path/to/data/venv/bin/python -B /path/to/repo/scripts/videoTranscript/image_embedding.py /path/to/data/siglip2
```

Set `VIDEO_FRAME_EMBEDDING_COMMAND=/path/to/data/frame-query` in the server
environment. Restart the server and reprocess the videos to index. Disabling
the command skips image search. The query encoder only runs when the requested
files contain a readable index for this model. The server limits it to five
seconds. The image path can fail independently of text search.

Each `frames` item can carry an optional `embedding` with 768 finite, normalized
values. The server associates the vector with the frame chunk in the same
transaction and keeps the vector out of chat results. Replacing a video removes
its old image vectors, including those for retained chat references.

Image similarity is a search hint. Chat still receives timed descriptions,
speech and OCR. A match can suggest where to look even if a detail is absent
from the description. Use the original video to verify fine details.

## How processing works

- FFmpeg copies the H.264 video and optional AAC audio into a seekable MP4.
  The original stays intact. Other codecs may require a different adapter.
- Whisper uses the first audio track at 16 kHz mono, offline. An optional
  `data/ready/<sha256>.json` transcript for the exact source bytes skips ASR.
  Frame recognition still runs. Silent recordings need OCR text or a frame description.
- With `data/frameText` installed, FFmpeg checks scenes at 1 fps and samples a
  frame at least every five seconds. It spreads the 1,800-frame limit across the
  recording and adds scene changes as the budget permits. Vision reads simplified
  Chinese and English. Similar frames are skipped for up to 30 seconds. If OCR
  fails, the server logs a warning and keeps available speech and completed frame
  text. Temporary frames are removed.
- For slides with file extensions, Vision reads the frame again in English.
  The adapter uses the positions of matching cells to keep each category and
  its extensions on one line. It can recover a missing cell from the previous
  frame if the label is still visible, at least three other rows match, the
  surrounding text is unchanged and no unpaired extension is present.
  Recompile `frameText.swift` when upgrading. Older binaries only emit plain text.
- The adapter accepts recordings up to two hours. Download, processing and
  preview upload share the server's roughly five-minute parse deadline.
  Precompute speech for long recordings. No cloud ASR or OCR service is used.
- The server groups utterances at pauses, 30 seconds or 400 characters. It keeps
  utterances intact and stores the time range with each chunk. The preview is
  private. A signed URL lasts three hours. The player requests a new URL
  on a playback error and resumes at the last known position.
- Scoped search combines embedding results with literal matches over timed
  chunks. Weighted reciprocal rank fusion favors full phrases over partial
  word matches. Adjacent segments with different speech remain searchable.
  Matching table lookups collapse repeated copies of the same rows. If one search
  path fails, the other can still return results.
- For questions about the left and right sides of a single view, the model
  receives one frame per video if the highest-ranked hit describes both sides.
  The complete search list stays available for navigation. The filter uses
  English and Chinese query patterns and skips explicit comparisons.
- In the knowledge base, open the file's chunk count, search and click a time
  range. Playback starts up to two seconds early. The same control is available
  on video file citations in chat. A time range in the answer opens the
  video only when the tool results identify one matching source.

## Adapter contract

By default, the executable writes a JSON array to stdout and diagnostics to stderr. Keep
the output under 4 MiB. Use seconds from playback start, in increasing order,
with no overlaps. Each row must contain `text`. It can be empty if `ocr` has text.

```json
[
  { "start": 1.25, "end": 4.8, "text": "Open the settings.", "ocr": "Settings" },
  { "start": 5, "end": 10, "text": "", "ocr": "Network · Proxy" }
]
```

If the adapter produces descriptions, it writes an object instead. The
`segments` array follows the same rules. The independent `frames` array
contains up to 32 observations in increasing order. Each starts on a whole
second and ends at most one second later. A frame can overlap speech. At
least one array must contain evidence.

```json
{
  "frames": [{ "start": 3, "end": 4, "description": "Two boxes linked by a blue arrow." }],
  "segments": []
}
```

For timestamp playback, write `input.preview.mp4` next to `input.ts`. Run the
alignment and failure tests with the configured Python environment.

```sh
python -B -m unittest discover -s scripts/videoTranscript
```
