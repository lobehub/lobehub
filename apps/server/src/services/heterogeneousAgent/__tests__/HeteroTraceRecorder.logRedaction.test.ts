import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { ISnapshotStore } from '@lobechat/agent-tracing';
import debug from 'debug';
import { describe, expect, it, vi } from 'vitest';

import { HeteroTraceRecorder } from '../HeteroTraceRecorder';

const event = (content: string): AgentStreamEvent => ({
  data: { chunkType: 'text', content },
  operationId: 'op-1',
  stepIndex: 0,
  timestamp: 1,
  type: 'stream_chunk',
});

/** An ioredis ReplyError keeps the failed command, and with it the user's payload. */
const replyError = () =>
  Object.assign(new Error('OOM command not allowed'), {
    command: { args: ['secret-conversation-payload'], name: 'eval' },
  });

describe('HeteroTraceRecorder error logging', () => {
  it('logs a failed log append as its message, never the payload-carrying error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = {
      loadPartial: vi.fn(async () => null),
      savePartial: vi.fn(async () => undefined),
    } as unknown as ISnapshotStore;
    const traceLog = {
      append: vi.fn().mockRejectedValue(replyError()),
      read: vi.fn(),
      remove: vi.fn(),
    };
    const recorder = new HeteroTraceRecorder(store, traceLog);

    await recorder.appendBatch('op-1', [event('hi')]);

    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('OOM command not allowed');
    expect(logged).not.toContain('secret-conversation-payload');
    warn.mockRestore();
  });

  it('logs a failed log read as its message, never the payload-carrying error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = {
      loadPartial: vi.fn(async () => null),
      savePartial: vi.fn(async () => undefined),
    } as unknown as ISnapshotStore;
    const traceLog = {
      append: vi.fn(),
      read: vi.fn().mockRejectedValue(replyError()),
      remove: vi.fn(),
    };
    const recorder = new HeteroTraceRecorder(store, traceLog);

    expect(await recorder.finalize('op-1', { completionReason: 'done' })).toBeNull();

    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('OOM command not allowed');
    expect(logged).not.toContain('secret-conversation-payload');
    warn.mockRestore();
  });

  it('logs a failed cleanup as its message, never the payload-carrying error', async () => {
    const lines: string[] = [];
    const previous = debug.log;
    debug.log = (...args: unknown[]) => lines.push(args.map(String).join(' '));
    debug.enable('lobe-server:hetero-trace-recorder');
    const store = {
      loadPartial: vi.fn(async () => null),
      removePartial: vi.fn(async () => undefined),
      save: vi.fn(async () => undefined),
      savePartial: vi.fn(async () => undefined),
    } as unknown as ISnapshotStore;
    const traceLog = {
      append: vi.fn(async () => undefined),
      read: vi.fn(async () => [event('hi')]),
      remove: vi.fn().mockRejectedValue(replyError()),
    };
    const recorder = new HeteroTraceRecorder(store, traceLog);

    try {
      const prepared = await recorder.prepareFinalize('op-1', { completionReason: 'done' });
      expect(await prepared?.upload()).toBe(true);
      await prepared?.cleanup();
    } finally {
      debug.disable();
      debug.log = previous;
    }

    const logged = lines.join('\n');
    expect(logged).toContain('trace cleanup failed');
    expect(logged).toContain('OOM command not allowed');
    expect(logged).not.toContain('secret-conversation-payload');
  });
});
