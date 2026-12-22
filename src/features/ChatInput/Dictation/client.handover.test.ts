import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RealtimeAudioCapture } from './audio';
import type { RealtimeAsrWebSocket } from './client';
import { RealtimeDictationClient } from './client';
import {
  REALTIME_ASR_AUDIO,
  REALTIME_ASR_DEFERRED_LIMITS,
  REALTIME_ASR_EXTENDED_LIMITS,
  REALTIME_ASR_LIMITS,
  type RealtimeAsrSessionResponse,
} from './contract';
import type { DictationEditorAdapter, DictationGestureHandlers } from './editor';
import {
  DICTATION_EXTENDED_SESSION_MAX_MS,
  DICTATION_MAX_DURATION_MS,
  DICTATION_ROTATION,
} from './rotation';

const TEST_JWT = [
  'eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9',
  'eyJzdWIiOiJ1c2VyLTEifQ',
  'c2lnbmF0dXJl',
].join('.');

const sessionIdFor = (index: number) =>
  `00000000-0000-4000-8000-${index.toString().padStart(12, '0')}`;

class FakeSocket {
  binaryType: BinaryType = 'blob';
  bufferedAmount = 0;
  readyState = 0;
  sent: Array<ArrayBuffer | string> = [];
  sequence = 0;
  readonly listeners = new Map<string, Set<(event?: MessageEvent) => void>>();

  constructor(readonly sessionId: string) {}

  addEventListener(type: string, listener: (event?: MessageEvent) => void) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: (event?: MessageEvent) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: ArrayBuffer | string) {
    this.sent.push(data);
  }

  close = vi.fn(() => {
    this.readyState = 3;
  });

  open() {
    this.readyState = 1;
    this.emit('open');
  }

  serverEvent(event: Record<string, unknown>) {
    this.sequence += 1;
    this.emit('message', {
      data: JSON.stringify({ sequence: this.sequence, sessionId: this.sessionId, ...event }),
    } as MessageEvent);
  }

  final(segmentId: string, text: string) {
    this.serverEvent({ segmentId, text, type: 'transcript.final' });
  }

  partial(segmentId: string, text: string) {
    this.serverEvent({ segmentId, text, type: 'transcript.partial' });
  }

  get controls() {
    return this.sent
      .filter((data): data is string => typeof data === 'string')
      .map((data) => JSON.parse(data) as Record<string, unknown>)
      .map(({ type }) => type);
  }

  get frames() {
    return this.sent.filter((data) => typeof data !== 'string').length;
  }

  private emit(type: string, event?: MessageEvent) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

const createFixture = ({ deferred = true, extended = false } = {}) => {
  const sockets: FakeSocket[] = [];
  let gestures: DictationGestureHandlers = {};
  const onCompleted = vi.fn();
  let sessionCount = 0;
  let onFrame: ((frame: ArrayBuffer) => void) | undefined;
  const capture: RealtimeAudioCapture = {
    cancel: vi.fn().mockResolvedValue(undefined),
    start: vi.fn(async (frameHandler: (frame: ArrayBuffer) => void) => {
      onFrame = frameHandler;
    }),
    stop: vi.fn().mockResolvedValue(undefined),
  };
  const editor: DictationEditorAdapter = {
    begin: vi.fn((_onUserEdit, handlers) => {
      gestures = handlers ?? {};
      return { anchor: 0, prefix: '', suffix: '' };
    }),
    dispose: vi.fn(),
    finalize: vi.fn(),
    render: vi.fn(),
  };
  const stream = { getTracks: () => [{ stop: vi.fn() }] } as unknown as MediaStream;
  const createSession = vi.fn(async (): Promise<RealtimeAsrSessionResponse> => {
    sessionCount += 1;
    const sessionId = sessionIdFor(sessionCount);
    return {
      audio: REALTIME_ASR_AUDIO,
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
      limits: extended ? REALTIME_ASR_EXTENDED_LIMITS : REALTIME_ASR_LIMITS,
      protocolVersion: 1,
      sessionId,
      token: TEST_JWT,
      websocketUrl: `wss://asr.example.test/api/v1/realtime/ws?sessionId=${sessionId}`,
    };
  });
  const createWebSocket = vi.fn((url: string) => {
    const sessionId = new URL(url).searchParams.get('sessionId')!;
    const socket = new FakeSocket(sessionId);
    sockets.push(socket);
    // Handshake as soon as the connector has attached its listeners.
    setTimeout(() => {
      socket.open();
      socket.serverEvent(
        deferred
          ? {
              audio: REALTIME_ASR_AUDIO,
              deferredLimits: REALTIME_ASR_DEFERRED_LIMITS,
              limits: extended ? REALTIME_ASR_EXTENDED_LIMITS : REALTIME_ASR_LIMITS,
              protocolVersion: 1,
              type: 'session.accepted',
            }
          : {
              audio: REALTIME_ASR_AUDIO,
              limits: extended ? REALTIME_ASR_EXTENDED_LIMITS : REALTIME_ASR_LIMITS,
              protocolVersion: 1,
              type: 'session.ready',
            },
      );
    }, 0);
    return socket as unknown as RealtimeAsrWebSocket;
  });
  const client = new RealtimeDictationClient({
    createCapture: vi.fn().mockResolvedValue(capture),
    createSession,
    createWebSocket,
    editor,
    onCompleted,
    requestMicrophone: vi.fn().mockResolvedValue(stream),
    wallClockNow: () => 1_000_000,
  });

  const emitFrames = (count: number) => {
    for (let index = 0; index < count; index += 1) onFrame?.(new ArrayBuffer(6400));
  };

  return {
    capture,
    client,
    createSession,
    editor,
    emitFrames,
    gestures: () => gestures,
    onCompleted,
    sockets,
  };
};

const lastRender = (editor: DictationEditorAdapter) =>
  vi.mocked(editor.render).mock.calls.at(-1)?.[0];

describe('RealtimeDictationClient session handover', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('exposes the 5 minute budget and start time while listening', async () => {
    const { client } = createFixture();
    await client.start();

    expect(client.getSnapshot()).toMatchObject({
      listeningStartedAt: 1_000_000,
      maxDurationMs: DICTATION_MAX_DURATION_MS,
      status: 'listening',
    });
  });

  it('warms the next session and hands over at the first pause after 45 seconds', async () => {
    const { client, createSession, editor, emitFrames, sockets } = createFixture();
    await client.start();
    const [first] = sockets;

    emitFrames(DICTATION_ROTATION.prewarmAfterFrames);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(sockets[1].controls).toEqual(['session.auth']);

    emitFrames(DICTATION_ROTATION.handoverAfterFrames - DICTATION_ROTATION.prewarmAfterFrames);
    first.partial('a-1', '第一句');
    // Still mid-sentence: no handover until the segment is final.
    expect(first.controls).not.toContain('session.end');

    first.final('a-1', '第一句。');
    await vi.waitFor(() => expect(sockets[1].controls).toContain('session.start'));
    await vi.waitFor(() => expect(first.controls).toContain('session.end'));

    const framesBefore = first.frames;
    emitFrames(3);
    expect(first.frames).toBe(framesBefore);
    expect(sockets[1].frames).toBe(3);

    // The relieved session may still deliver a trailing segment; it stays in order.
    first.final('a-2', '尾巴。');
    sockets[1].partial('b-1', '第二');
    expect(lastRender(editor)).toBe('第一句。尾巴。第二');
    first.serverEvent({ forwardedAudioMs: 45_000, type: 'session.completed' });
    expect(first.close).toHaveBeenCalled();

    sockets[1].final('b-1', '第二句。');
    await client.stop();
    expect(sockets[1].controls).toContain('session.end');
    sockets[1].serverEvent({ forwardedAudioMs: 600, type: 'session.completed' });

    expect(editor.finalize).toHaveBeenCalledWith('第一句。尾巴。第二句。');
    await vi.waitFor(() => expect(client.getSnapshot().status).toBe('idle'));
  });

  it('hands over without a pause before the Gateway frame budget runs out', async () => {
    const { client, emitFrames, sockets } = createFixture();
    await client.start();

    emitFrames(DICTATION_ROTATION.hardHandoverFrames);
    await vi.waitFor(() => expect(sockets[1].controls).toContain('session.start'));
    expect(sockets[0].frames).toBe(DICTATION_ROTATION.hardHandoverFrames);
    expect(sockets[0].frames).toBeLessThan(REALTIME_ASR_LIMITS.maxFrames);
    expect(client.getSnapshot().status).toBe('listening');
  });

  it('never sends audio to a relieved session after its session.end', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { client, emitFrames, sockets } = createFixture();
    const starting = client.start();
    await vi.advanceTimersByTimeAsync(0);
    await starting;

    emitFrames(DICTATION_ROTATION.hardHandoverFrames - 1);
    // The network backs up just as the hard handover fires.
    sockets[0].bufferedAmount = Number.MAX_SAFE_INTEGER;
    emitFrames(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets[1].controls).toContain('session.start');

    await vi.advanceTimersByTimeAsync(1500);
    sockets[0].bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(100);

    const endIndex = sockets[0].sent.findIndex(
      (data) => typeof data === 'string' && data.includes('session.end'),
    );
    expect(endIndex).toBeGreaterThan(-1);
    expect(sockets[0].sent.slice(endIndex + 1).some((data) => typeof data !== 'string')).toBe(
      false,
    );
    await client.cancel();
  });

  it('keeps a relieved session’s unfinished words when it never sends its final', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { client, editor, emitFrames, sockets } = createFixture();
    const starting = client.start();
    await vi.advanceTimersByTimeAsync(0);
    await starting;

    emitFrames(DICTATION_ROTATION.hardHandoverFrames - 1);
    sockets[0].partial('a-1', '说到一半');
    emitFrames(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets[1].controls).toContain('session.start');

    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets[0].close).toHaveBeenCalled();

    await client.cancel();
    expect(editor.finalize).toHaveBeenCalledWith('说到一半');
  });

  it('stops on its own at 5 minutes and keeps the text', async () => {
    const { client, editor, emitFrames, sockets } = createFixture();
    await client.start();

    for (
      let guard = 0;
      client.getSnapshot().status === 'listening' && guard < DICTATION_ROTATION.totalFrames + 10;
      guard += 1
    ) {
      emitFrames(1);
      // Real frames arrive every 200ms; yield so warm-ups and handovers can connect.
      if (guard % 5 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    }

    const framesSent = sockets.reduce((total, socket) => total + socket.frames, 0);
    expect(framesSent).toBe(DICTATION_ROTATION.totalFrames);
    expect(sockets.every((socket) => socket.frames < REALTIME_ASR_LIMITS.maxFrames)).toBe(true);
    await vi.waitFor(() => expect(sockets.at(-1)!.controls).toContain('session.end'));

    sockets.at(-1)!.final('z', '最后一句。');
    sockets.at(-1)!.serverEvent({ forwardedAudioMs: 1000, type: 'session.completed' });
    // Sessions relieved along the way still get to confirm their end first.
    expect(editor.finalize).not.toHaveBeenCalled();
    for (const socket of sockets.slice(0, -1)) {
      socket.serverEvent({ forwardedAudioMs: 56_000, type: 'session.completed' });
    }
    await vi.waitFor(() => expect(editor.finalize).toHaveBeenCalledWith('最后一句。'));
  });

  it('does not hand over when the pause arrives after the user stopped', async () => {
    const { client, editor, emitFrames, sockets } = createFixture();
    await client.start();

    emitFrames(DICTATION_ROTATION.handoverAfterFrames);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    await client.stop();
    expect(sockets[0].controls).toContain('session.end');

    // The final for the last words lands after stop: it must not start a relay.
    sockets[0].final('a-1', '说完了。');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sockets[1].controls).not.toContain('session.start');

    sockets[0].serverEvent({ forwardedAudioMs: 45_000, type: 'session.completed' });
    expect(editor.finalize).toHaveBeenCalledWith('说完了。');
    await vi.waitFor(() => expect(client.getSnapshot().status).toBe('idle'));
  });

  it('waits for a relieved session’s last final before finishing the dictation', async () => {
    const { client, editor, emitFrames, sockets } = createFixture();
    await client.start();

    emitFrames(DICTATION_ROTATION.hardHandoverFrames - 1);
    sockets[0].partial('a-1', '前半');
    emitFrames(1);
    await vi.waitFor(() => expect(sockets[1].controls).toContain('session.start'));

    await client.stop();
    sockets[1].final('b-1', '后半。');
    sockets[1].serverEvent({ forwardedAudioMs: 400, type: 'session.completed' });
    sockets[1].close();
    expect(editor.finalize).not.toHaveBeenCalled();
    expect(sockets[0].close).not.toHaveBeenCalled();

    sockets[0].final('a-1', '前半句，');
    sockets[0].serverEvent({ forwardedAudioMs: 56_000, type: 'session.completed' });
    await vi.waitFor(() => expect(editor.finalize).toHaveBeenCalledWith('前半句，后半。'));
    await vi.waitFor(() => expect(client.getSnapshot().status).toBe('idle'));
  });

  it('counts pre-roll toward the next session’s frame budget', async () => {
    const { client, emitFrames, sockets } = createFixture();
    await client.start();

    emitFrames(DICTATION_ROTATION.hardHandoverFrames);
    // The replacement is still connecting: these buffer as its pre-roll.
    emitFrames(21);
    await vi.waitFor(() => expect(sockets[1].controls).toContain('session.start'));
    expect(sockets[1].frames).toBe(21);

    emitFrames(DICTATION_ROTATION.hardHandoverFrames - 21);
    await vi.waitFor(() => expect(sockets[2]?.controls).toContain('session.start'));
    expect(sockets[1].frames).toBe(DICTATION_ROTATION.hardHandoverFrames);
  });

  it('stops a legacy single session gracefully instead of hitting the Gateway limit', async () => {
    const { client, emitFrames, sockets } = createFixture({ deferred: false });
    await client.start();
    await vi.waitFor(() => expect(client.getSnapshot().maxDurationMs).toBeLessThan(60_000));

    emitFrames(DICTATION_ROTATION.singleSessionFrames);
    await vi.waitFor(() => expect(sockets[0].controls).toContain('session.end'));
    expect(sockets).toHaveLength(1);
    expect(sockets[0].frames).toBeLessThan(REALTIME_ASR_LIMITS.maxFrames);
  });
});

describe('RealtimeDictationClient with the 5 minute session profile', () => {
  it('carries the whole dictation on one session and never relays', async () => {
    const { client, editor, emitFrames, sockets } = createFixture({ extended: true });
    await client.start();
    await vi.waitFor(() =>
      expect(client.getSnapshot().maxDurationMs).toBe(DICTATION_EXTENDED_SESSION_MAX_MS),
    );

    emitFrames(DICTATION_ROTATION.hardHandoverFrames + 50);
    sockets[0].final('a', '一口气说很久。');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sockets).toHaveLength(1);
    expect(client.getSnapshot().status).toBe('listening');

    emitFrames(
      DICTATION_ROTATION.extendedSessionFrames - DICTATION_ROTATION.hardHandoverFrames - 50,
    );
    await vi.waitFor(() => expect(sockets[0].controls).toContain('session.end'));
    expect(sockets).toHaveLength(1);
    expect(sockets[0].frames).toBe(DICTATION_ROTATION.extendedSessionFrames);
    expect(sockets[0].frames).toBeLessThan(REALTIME_ASR_EXTENDED_LIMITS.maxFrames);

    sockets[0].serverEvent({ forwardedAudioMs: 299_600, type: 'session.completed' });
    expect(editor.finalize).toHaveBeenCalledWith('一口气说很久。');
  });
});

describe('RealtimeDictationClient editing gestures', () => {
  it('finishes on a click into the text, keeps the text and hands it to the polisher', async () => {
    const { client, editor, gestures, onCompleted, sockets } = createFixture();
    await client.start();
    sockets[0].final('a', '我想。然后。');

    gestures().onPlaceCaret?.();
    await vi.waitFor(() => expect(sockets[0].controls).toContain('session.end'));
    sockets[0].serverEvent({ forwardedAudioMs: 2000, type: 'session.completed' });

    expect(editor.finalize).toHaveBeenCalledWith('我想。然后。');
    expect(onCompleted).toHaveBeenCalledWith('我想。然后。');
  });

  it('takes back everything on Escape and does not polish', async () => {
    const { client, editor, gestures, onCompleted, sockets } = createFixture();
    await client.start();
    sockets[0].final('a', '不要了。');

    gestures().onEscape?.();
    await vi.waitFor(() => expect(sockets[0].controls).toContain('session.cancel'));
    sockets[0].serverEvent({ forwardedAudioMs: 1000, type: 'session.cancelled' });

    expect(editor.finalize).toHaveBeenCalledWith('');
    expect(editor.finalize).toHaveBeenCalledOnce();
    expect(onCompleted).not.toHaveBeenCalled();
  });

  it('does not polish a dictation the user cancelled with the button', async () => {
    const { client, editor, onCompleted, sockets } = createFixture();
    await client.start();
    sockets[0].final('a', '保留。');

    await client.cancel();
    sockets[0].serverEvent({ forwardedAudioMs: 1000, type: 'session.cancelled' });

    expect(editor.finalize).toHaveBeenCalledWith('保留。');
    expect(onCompleted).not.toHaveBeenCalled();
  });
});
