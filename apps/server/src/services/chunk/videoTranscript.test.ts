// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

import { buildTranscript, transcribeVideo } from './videoTranscript';

const { settings, transcribe, config } = vi.hoisted(() => ({
  config: { SYSTEM_AGENT: '' },
  settings: vi.fn(),
  transcribe: vi.fn(),
}));

vi.mock('@/envs/app', () => ({ appEnv: config }));
vi.mock('@/database/models/user', () => ({
  UserModel: class {
    getUserSettings = settings;
  },
}));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(async () => ({ transcribe })),
}));

const first = { end: 3.8, start: 1.25, text: 'First step.' };
const second = { end: 7.5, start: 3.75, text: ' Next step. ' };
const last = { end: 84, start: 80.4, text: 'Closing remarks.' };

describe('buildTranscript', () => {
  it('joins adjacent speech, preserving precise times and distinct search targets after a gap', () => {
    const result = buildTranscript([first, second, last]);
    expect(result.chunks).toEqual([
      {
        index: 0,
        metadata: { endTime: 7.5, startTime: 1.25 },
        text: '[00:00:01–00:00:08] First step. Next step.',
        type: 'DocumentChunk',
      },
      {
        index: 1,
        metadata: { endTime: 84, startTime: 80.4 },
        text: '[00:01:20–00:01:24] Closing remarks.',
        type: 'DocumentChunk',
      },
    ]);
    expect(result.content).toBe(result.chunks.map((chunk) => chunk.text).join('\n'));
  });

  it('keeps adjacent ranges bounded and does not wrap at one hour', () => {
    const { chunks } = buildTranscript([
      { ...first, end: 3625, start: 3600 },
      { ...last, end: 3640, start: 3625 },
    ]);
    expect(chunks.map((c) => c.metadata.startTime)).toEqual([3600, 3625]);
    expect(chunks[0].text).toContain('[01:00:00–01:00:25]');
  });

  it.each([
    { segments: undefined },
    { segments: [] },
    { segments: [last, first] },
    { segments: [{ ...first, end: 0 }] },
    { segments: [{ ...first, start: -1 }] },
    { segments: [{ ...first, text: '  ' }] },
    { segments: [{ ...first, end: Infinity }] },
  ])(
    'rejects empty or invalid timing without synthesizing citations: $segments',
    ({ segments }) => {
      expect(() => buildTranscript(segments)).toThrow(/timestamp/i);
    },
  );
});

describe('transcribeVideo', () => {
  const db = {} as LobeChatDatabase;
  const opts = {
    bytes: new Uint8Array([1, 2, 3]),
    db,
    fileType: 'video/mp4',
    signal: new AbortController().signal,
    userId: 'user',
  };
  beforeEach(() => {
    vi.clearAllMocks();
    config.SYSTEM_AGENT = '';
    settings.mockResolvedValue({});
    transcribe.mockResolvedValue({ segments: [first], text: first.text });
  });

  it.each(['mp4', 'webm'])('passes the original %s to the configured ASR runtime', async (type) => {
    config.SYSTEM_AGENT = 'asr=server/other';
    settings.mockResolvedValue({ systemAgent: { asr: { model: 'timed', provider: 'chosen' } } });
    const result = await transcribeVideo({ ...opts, fileType: 'video/' + type });
    expect(initModelRuntimeFromDB).toHaveBeenCalledWith(db, 'user', 'chosen', undefined);
    const [payload, options] = transcribe.mock.calls[0];
    expect(payload).toMatchObject({ model: 'timed', responseFormat: 'verbose_json' });
    expect(payload.file.type).toBe('video/' + type);
    expect(payload.file.name).toBe('video.' + type);
    expect(new Uint8Array(await payload.file.arrayBuffer())).toEqual(opts.bytes);
    expect(options).toMatchObject({ signal: opts.signal, user: 'user' });
    expect(result.chunks[0].metadata).toEqual({ endTime: first.end, startTime: first.start });
  });

  it('uses the deployment setting for shared workspace files, never a personal endpoint', async () => {
    config.SYSTEM_AGENT = 'asr=team/speech';
    await transcribeVideo({ ...opts, workspaceId: 'ws' });
    expect(settings).not.toHaveBeenCalled();
    expect(initModelRuntimeFromDB).toHaveBeenCalledWith(db, 'user', 'team', 'ws');
  });

  it('does not send a file to an implicit provider', async () => {
    await expect(transcribeVideo(opts)).rejects.toThrow(/configure/i);
    expect(initModelRuntimeFromDB).not.toHaveBeenCalled();
  });

  it('rejects plain text instead of inventing a timestamp', async () => {
    config.SYSTEM_AGENT = 'asr=team/speech';
    transcribe.mockResolvedValueOnce({ text: 'No timing information.' });
    await expect(transcribeVideo(opts)).rejects.toThrow(/timestamp/i);
  });

  it('does not expose raw provider failures to the task or log', async () => {
    config.SYSTEM_AGENT = 'asr=team/speech';
    transcribe.mockRejectedValueOnce(new Error('private input'));
    await expect(transcribeVideo(opts)).rejects.toThrow('Video transcription failed');
  });

  it('does not invoke ASR after cancellation', async () => {
    config.SYSTEM_AGENT = 'asr=team/speech';
    await expect(transcribeVideo({ ...opts, signal: AbortSignal.abort() })).rejects.toThrow();
    expect(transcribe).not.toHaveBeenCalled();
  });
});
