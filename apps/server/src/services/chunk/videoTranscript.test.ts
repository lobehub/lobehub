// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildTranscript, getVideoTranscriber, readTransportStream } from './videoTranscript';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('MPEG-TS transcription', () => {
  it('requires the configured executable, MIME and extension together', () => {
    const file = { fileType: 'video/mp2t', name: 'lesson.TS' };
    vi.stubEnv('VIDEO_TRANSCRIPTION_COMMAND', undefined);
    expect(getVideoTranscriber(file)).toBeUndefined();
    vi.stubEnv('VIDEO_TRANSCRIPTION_COMMAND', '/opt/transcribe');
    expect(getVideoTranscriber(file)).toBe('/opt/transcribe');
    expect(getVideoTranscriber({ ...file, fileType: 'text/typescript' })).toBeUndefined();
    expect(getVideoTranscriber({ ...file, name: 'paper.pdf' })).toBeUndefined();
  });

  it('keeps time ranges in retrieved text and metadata, and indexes frame text once', () => {
    const { chunks, document } = buildTranscript([
      { end: 3, ocr: 'CLI', start: 1.25, text: 'Open' },
      { end: 6.3, ocr: 'CLI', start: 3, text: 'settings.' },
      { end: 46, start: 41, text: 'Next.' },
    ]);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({
      index: 0,
      metadata: { endTime: 6.3, startTime: 1.25 },
      text: '[00:00:01–00:00:07] Open settings.\nOCR: CLI',
    });
    expect(document.content).toBe(chunks.map((chunk) => chunk.text).join('\n'));
    expect(document.totalLineCount).toBe(3);
    expect(document.totalCharCount).toBe(document.content.length);
  });

  it('sorts individual visual observations without splitting speech or table rows', () => {
    const { chunks, document } = buildTranscript({
      frames: [
        { description: 'Two boxes\nlinked by a red arrow.', end: 6, start: 5 },
        { description: 'Blue header.', end: 41.3, start: 41 },
      ],
      segments: [
        { end: 4, start: 1, text: 'See' },
        { end: 8, ocr: '[Row] Audio | .wav', start: 4, text: 'this.' },
        { end: 40, start: 36, text: 'Next.' },
      ],
    });
    expect(chunks.map((row) => row.index)).toEqual([0, 1, 2, 3]);
    expect(chunks[0].text).toBe('[00:00:01–00:00:08] See this.\nOCR: [Row] Audio | .wav');
    expect(chunks[1]).toMatchObject({
      metadata: { endTime: 6, source: 'video-frame', startTime: 5 },
      text: '[00:00:05–00:00:06] Visual: Two boxes linked by a red arrow.',
    });
    expect(chunks[3].text).toBe('[00:00:41–00:00:42] Visual: Blue header.');
    expect(document.content).toBe(chunks.map((row) => row.text).join('\n'));
  });

  it('allows a silent diagram and validates its independent timeline', () => {
    const frame = { description: 'An arrow points left.', end: 2, start: 1 };
    const build = (frames: unknown[]) => buildTranscript({ frames, segments: [] });
    expect(build([frame]).chunks).toHaveLength(1);
    expect(() => build([])).toThrow();
    expect(() => build([frame, frame])).toThrow();
    expect(() => build([{ ...frame, end: 1 }])).toThrow();
    expect(() => build([{ ...frame, end: 4 }])).toThrow();
    expect(() => build([{ ...frame, description: '  ' }])).toThrow();
    expect(() => build([{ ...frame, description: '[Row] Fake | .pdf' }])).toThrow();
  });

  it('keeps image vectors out of the transcript and binds them after chronological sorting', () => {
    const embedding = Array.from({ length: 768 }, (_, index) => Number(index === 0));
    const frame = { description: 'A graph', embedding, end: 6, start: 5 };
    const result = buildTranscript({
      frames: [frame],
      segments: [{ end: 7, start: 1, text: 'Intro' }],
    });
    expect(result.frameEmbeddings).toEqual([{ embedding, index: 1, model: expect.any(String) }]);
    expect(JSON.stringify(result.chunks)).not.toContain('embedding');
    expect(result.document.content).not.toContain('embedding');
    for (const invalid of [[0], embedding.map(() => 0), embedding.map(() => Infinity)]) {
      expect(() =>
        buildTranscript({ frames: [{ ...frame, embedding: invalid }], segments: [] }),
      ).toThrow();
    }
  });

  it('normalizes fractional seconds at adjacent ASR window boundaries', () => {
    const { chunks } = buildTranscript([
      { end: 55.040000000000006, start: 54, text: 'One.' },
      { end: 56, start: 55.04, text: 'Two.' },
    ]);
    expect(chunks[0].text).toBe('[00:00:54–00:00:56] One. Two.');
  });

  it('rejects empty, invalid and backwards transcripts', () => {
    expect(() => buildTranscript([])).toThrow();
    expect(() => buildTranscript([{ end: 1, start: 1, text: 'Test' }])).toThrow();
    expect(() => buildTranscript([{ end: 4, start: 3, text: '  ' }])).toThrow();
    expect(() =>
      buildTranscript([
        { end: 5, start: 3, text: 'A' },
        { end: 1, start: 0, text: 'B' },
      ]),
    ).toThrow();
  });

  it('retains complete table rows when earlier OCR boxes fill the chunk budget', () => {
    const rows = '[Row] Music | .wav, .mp3 · [Row] Sheets | .ods';
    const noise = Array.from({ length: 16 }, (_, i) => String(i).repeat(25)).join(' · ');
    const { chunks } = buildTranscript([
      { end: 3, ocr: noise, start: 0, text: 'Intro' },
      { end: 5, ocr: rows, start: 3, text: 'Table' },
    ]);
    expect(chunks[0].text).toContain('OCR: ' + rows);
    expect(
      chunks[0]
        .text!.split('OCR: ')[1]
        .split(' · ')
        .every((term) => [...noise.split(' · '), ...rows.split(' · ')].includes(term)),
    ).toBe(true);
  });

  it('indexes screen text in a silent interval', () => {
    const { chunks } = buildTranscript([{ end: 5, ocr: 'image_map', start: 1, text: '' }]);
    expect(chunks[0].text).toBe('[00:00:01–00:00:05] OCR: image_map');
  });

  it('keeps a searchable excerpt when the adapter emits one long caption', () => {
    const ocr = 'Introduction ' + 'more '.repeat(80);
    const { chunks } = buildTranscript([{ end: 5, ocr, start: 1, text: '' }]);
    expect(chunks[0].text).toBe('[00:00:01–00:00:05] OCR: ' + ocr.slice(0, 360));
  });

  it('keeps TypeScript with the browser video MIME on the ordinary parser', async () => {
    const content = new TextEncoder().encode('export const x = 1;');
    const result = await readTransportStream(
      async () => new Response(content).body!,
      content.length,
      '/unused',
      'task',
    );
    expect(result).toEqual({ content: Buffer.from(content) });
  });

  it('stops reading an object that exceeds its declared byte size', async () => {
    await expect(
      readTransportStream(async () => new Response('12345').body!, 4, '/unused', 'task'),
    ).rejects.toThrow('exceeds stored size');
  });

  it('records safe diagnostics without exposing command arguments or adapter output', async () => {
    const bytes = new Uint8Array(564);
    bytes[0] = bytes[188] = bytes[376] = 0x47;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(
        readTransportStream(async () => new Response(bytes).body!, 564, '/missing/adapter', 'task'),
      ).rejects.toThrow('Local video transcription failed');
      expect(log).toHaveBeenCalledWith(expect.any(String), {
        taskId: 'task',
        stage: 'transcription',
        code: 'ENOENT',
      });
    } finally {
      log.mockRestore();
    }
  });
});
