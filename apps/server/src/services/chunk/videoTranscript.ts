import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { ASYNC_TASK_TIMEOUT } from '@lobechat/business-config/server';
import {
  isTransportStreamHeader,
  TRANSPORT_STREAM_HEADER_SIZE,
} from '@lobechat/utils/transportStream';
import { z } from 'zod';

import {
  FILE_PARSE_SIZE_LIMIT_ERROR_MESSAGE,
  MAX_FILE_PARSE_SIZE,
  MAX_UPLOAD_FILE_SIZE,
} from '@/const/file';
import { type NewChunkItem } from '@/database/schemas';
import { FileParseError } from '@/server/services/fileParse/errors';

import { FRAME_MODEL, frameEmbeddingSchema } from './videoEmbedding';

export const getVideoTranscriber = (file: { fileType: string; name: string }) => {
  const command = process.env.VIDEO_TRANSCRIPTION_COMMAND;
  if (
    command &&
    path.isAbsolute(command) &&
    file.fileType === 'video/mp2t' &&
    /\.ts$/i.test(file.name)
  ) {
    return command;
  }
};

// Adjacent Whisper windows can report the same boundary a few ulps apart.
const roundToMilliseconds = (seconds: number) => Math.round(seconds * 1000) / 1000;

const segmentsSchema = z
  .array(
    z
      .object({
        end: z.number().positive().transform(roundToMilliseconds),
        ocr: z.string().trim().max(1000).optional(),
        start: z.number().nonnegative().transform(roundToMilliseconds),
        text: z.string().trim().max(2000),
      })
      .refine((row) => !!(row.text || row.ocr)),
  )
  .max(50_000);

const transcriptSchema = z
  .object({
    frames: z
      .array(
        z.object({
          description: z
            .string()
            .trim()
            .min(1)
            .max(500)
            .refine((text) => !text.includes('\0') && !/[<>[\]]|OCR:/i.test(text))
            .transform((text) => text.replaceAll(/\s+/g, ' ')),
          embedding: frameEmbeddingSchema.optional(),
          end: z.number().positive().max(7200).transform(roundToMilliseconds),
          start: z.number().int().nonnegative(),
        }),
      )
      .max(32),
    segments: segmentsSchema,
  })
  .refine(({ frames, segments }) => frames.length > 0 || segments.length > 0);

const timestamp = (seconds: number) =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');

export const buildTranscript = (input: unknown) => {
  const parsed = transcriptSchema.safeParse(
    Array.isArray(input) ? { frames: [], segments: input } : input,
  );
  if (!parsed.success) throw new Error('Invalid or empty video transcript');
  const { frames, segments } = parsed.data;
  const chunks: (NewChunkItem & {
    metadata: { endTime: number; source?: 'video-frame'; startTime: number };
  })[] = [];
  let start = 0;
  let end = 0;
  let speech = '';
  const screen = new Set<string>();
  let active = false;

  const flush = () => {
    const time = `[${timestamp(Math.floor(start))}–${timestamp(Math.ceil(end))}]`;
    // Keep table cells together. A truncated row can change the meaning of a category.
    const lines = [...screen].sort(
      (a, b) => Number(b.startsWith('[Row] ')) - Number(a.startsWith('[Row] ')),
    );
    const selected: string[] = [];
    let length = 0;
    for (const line of lines) {
      const size = line.length + (selected.length ? 3 : 0);
      if (length + size > 360) continue;
      selected.push(line);
      length += size;
      if (selected.length === 15) break;
    }
    const ocr =
      selected.join(' · ') || lines.find((line) => !line.startsWith('[Row] '))?.slice(0, 360);
    if (!speech && !ocr) throw new Error('No usable speech or screen text in video chunk');
    chunks.push({
      metadata: { endTime: end, startTime: start },
      text: `${time} ${[speech, ocr && 'OCR: ' + ocr].filter(Boolean).join('\n')}`,
      type: 'DocumentChunk',
    });
    speech = '';
    active = false;
    screen.clear();
  };

  for (const segment of segments) {
    if (segment.end <= segment.start || segment.start < end)
      throw new Error('Invalid transcript time range');
    if (
      active &&
      (segment.end - start > 30 ||
        segment.start - end > 2 ||
        speech.length + segment.text.length > 400)
    )
      flush();
    if (!active) start = segment.start;
    active = true;
    if (/[a-z\d.!?]$/i.test(speech) && /^[a-z\d]/i.test(segment.text)) speech += ' ';
    speech += segment.text;
    end = segment.end;
    if (segment.ocr) {
      for (const line of segment.ocr.split(' · ')) {
        if (line) screen.add(line);
      }
    }
  }
  if (active) flush();

  // A still is evidence for its own second, even when a speech chunk spans it.
  let previous = -1;
  for (const frame of frames) {
    if (frame.start <= previous || frame.end <= frame.start || frame.end > frame.start + 1)
      throw new Error('Invalid video frame time range');
    previous = frame.start;
    chunks.push({
      metadata: { endTime: frame.end, source: 'video-frame', startTime: frame.start },
      text: `[${timestamp(frame.start)}–${timestamp(Math.ceil(frame.end))}] Visual: ${frame.description}`,
      type: 'DocumentChunk',
    });
  }
  if (frames.length) chunks.sort((a, b) => a.metadata.startTime - b.metadata.startTime);
  const vectors = new Map(frames.map((frame) => [frame.start, frame.embedding]));
  const frameEmbeddings: { embedding: number[]; index: number; model: string }[] = [];
  chunks.forEach((chunk, index) => {
    chunk.index = index;
    if (chunk.metadata.source !== 'video-frame') return;
    const embedding = vectors.get(chunk.metadata.startTime);
    if (embedding) frameEmbeddings.push({ embedding, index, model: FRAME_MODEL });
  });
  const content = chunks.map((chunk) => chunk.text).join('\n');
  return {
    chunks,
    frameEmbeddings,
    document: {
      content,
      metadata: { source: 'video-transcript' },
      totalCharCount: content.length,
      totalLineCount: content.split('\n').length,
    },
  };
};

// Only the server selects the executable. Pass a private scratch path, never the
// original name, a signed URL or the server's credentials to the ASR process.
export const readTransportStream = async (
  open: (signal: AbortSignal) => Promise<AsyncIterable<Uint8Array>>,
  size: number,
  command: string,
  taskId: string,
  savePreview?: (stream: AsyncIterable<Uint8Array>, signal: AbortSignal) => Promise<unknown>,
) => {
  if (size > MAX_UPLOAD_FILE_SIZE)
    throw new FileParseError('INPUT_TOO_LARGE', 'Video exceeds upload limit');
  const dir = await mkdtemp(path.join(tmpdir(), 'lobe-video-'));
  const filePath = path.join(dir, 'input.ts');
  const signal = AbortSignal.timeout(ASYNC_TASK_TIMEOUT - 5000);
  try {
    const source = await open(signal);

    const header = Buffer.alloc(TRANSPORT_STREAM_HEADER_SIZE);
    let received = 0;
    async function* bounded(body: AsyncIterable<Uint8Array>) {
      for await (const part of body) {
        if (received + part.length > size)
          throw new FileParseError('INPUT_TOO_LARGE', 'Video exceeds stored size');
        if (received < header.length)
          header.set(part.subarray(0, header.length - received), received);
        received += part.length;
        yield part;
      }
    }
    await writeFile(filePath, bounded(source), { mode: 0o600, signal });
    if (received !== size) throw new Error('Incomplete video download');

    // Browsers also report video/mp2t for TypeScript. Only MPEG-TS has a sync byte every 188 bytes.
    if (!isTransportStreamHeader(header)) {
      if (size > MAX_FILE_PARSE_SIZE)
        throw new FileParseError('INPUT_TOO_LARGE', FILE_PARSE_SIZE_LIMIT_ERROR_MESSAGE);
      return { content: await readFile(filePath) };
    }

    const env: Record<string, string | undefined> = {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
    };
    const { stdout, stderr } = await promisify(execFile)(command, [filePath], {
      env: env as NodeJS.ProcessEnv,
      maxBuffer: 4 * 1024 * 1024,
      signal,
    }).catch((error: NodeJS.ErrnoException) => {
      const code = signal.aborted ? 'TIMEOUT' : (error.code ?? 'UNKNOWN');
      console.error('[videoTranscript] adapter failed', { code, stage: 'transcription', taskId });
      throw new Error('Local video transcription failed');
    });
    if (stderr.includes('VIDEO_OCR_PARTIAL'))
      console.warn(
        '[videoTranscript] Screen text recognition ended early. Indexing available content.',
        { stage: 'ocr', taskId },
      );
    if (stderr.includes('VIDEO_VISION_PARTIAL'))
      console.warn(
        '[videoTranscript] Frame descriptions ended early. Indexing available content.',
        { stage: 'vision', taskId },
      );
    if (stderr.includes('VIDEO_IMAGE_EMBEDDING_PARTIAL'))
      console.warn('[videoTranscript] Frame embeddings incomplete. Retaining descriptions.', {
        stage: 'image-embedding',
        taskId,
      });
    let data: unknown;
    try {
      data = JSON.parse(stdout);
    } catch {
      throw new Error('Invalid transcription output');
    }
    const transcript = buildTranscript(data);
    const preview = path.join(dir, 'input.preview.mp4');
    if (savePreview) {
      const info = await stat(preview).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (info?.isFile()) await savePreview(createReadStream(preview), signal);
    }
    return transcript;
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};
