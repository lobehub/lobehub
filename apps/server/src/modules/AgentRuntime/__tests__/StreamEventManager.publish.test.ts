import { beforeEach, describe, expect, it, vi } from 'vitest';

import { StreamEventManager } from '../StreamEventManager';

const mockPipeline = {
  exec: vi.fn(),
  expire: vi.fn(),
  xadd: vi.fn(),
};
mockPipeline.expire.mockReturnValue(mockPipeline);
mockPipeline.xadd.mockReturnValue(mockPipeline);

const mockRedis = {
  expire: vi.fn(),
  pipeline: vi.fn(() => mockPipeline),
  xadd: vi.fn(),
};

vi.mock('../redis', () => ({ getAgentRuntimeRedisClient: () => mockRedis }));

const event = (stepIndex: number, content = `chunk ${stepIndex}`) => ({
  data: { content },
  stepIndex,
  type: 'stream_chunk' as const,
});

/** An ioredis ReplyError keeps the command, and with it the user's payload. */
const replyError = () =>
  Object.assign(new Error('OOM command not allowed'), {
    command: { args: ['secret-conversation-payload'], name: 'xadd' },
  });

describe('StreamEventManager publishing', () => {
  let manager: StreamEventManager;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPipeline.expire.mockReturnValue(mockPipeline);
    mockPipeline.xadd.mockReturnValue(mockPipeline);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    manager = new StreamEventManager();
  });

  describe('publishStreamEvent', () => {
    it('appends and refreshes the retention in one round trip', async () => {
      mockPipeline.exec.mockResolvedValue([
        [null, '1-0'],
        [null, 1],
      ]);

      await expect(manager.publishStreamEvent('op-1', event(0))).resolves.toBe('1-0');

      expect(mockPipeline.exec).toHaveBeenCalledTimes(1);
      expect(mockPipeline.expire).toHaveBeenCalledWith('agent_runtime_stream:op-1', 7200);
      expect(mockRedis.xadd).not.toHaveBeenCalled();
      expect(mockRedis.expire).not.toHaveBeenCalled();
    });

    it('rethrows a bare message error that carries no command, args or cause', async () => {
      mockPipeline.exec.mockResolvedValue([
        [replyError(), null],
        [null, 0],
      ]);

      const error = await manager.publishStreamEvent('op-1', event(0)).catch((e) => e);

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe('OOM command not allowed');
      expect(error).not.toHaveProperty('command');
      expect(error.cause).toBeUndefined();
      expect(JSON.stringify([error.message, error.stack])).not.toContain('secret-conversation');
      expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
        'secret-conversation',
      );
    });
  });

  describe('publishStreamEvents', () => {
    it('writes an 8-event batch in one pipeline: 8 XADDs in order and one EXPIRE', async () => {
      const events = Array.from({ length: 8 }, (_, i) => event(i));
      mockPipeline.exec.mockResolvedValue([...events.map((_, i) => [null, `1-${i}`]), [null, 1]]);
      const stored: number[] = [];

      const ids = await manager.publishStreamEvents('op-1', events, (i) => stored.push(i));

      expect(ids).toEqual(events.map((_, i) => `1-${i}`));
      expect(stored).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      // One round trip instead of 8 XADD + 8 EXPIRE = 16 serial ones.
      expect(mockRedis.pipeline).toHaveBeenCalledTimes(1);
      expect(mockPipeline.exec).toHaveBeenCalledTimes(1);
      expect(mockRedis.xadd).not.toHaveBeenCalled();
      expect(mockRedis.expire).not.toHaveBeenCalled();
      expect(mockPipeline.xadd).toHaveBeenCalledTimes(8);
      expect(mockPipeline.expire).toHaveBeenCalledTimes(1);
      const stepOrder = mockPipeline.xadd.mock.calls.map(
        (call) => call[call.indexOf('stepIndex') + 1],
      );
      expect(stepOrder).toEqual(['0', '1', '2', '3', '4', '5', '6', '7']);
      expect(mockPipeline.xadd.mock.calls[0].slice(0, 2)).toEqual([
        'agent_runtime_stream:op-1',
        '*',
      ]);
    });

    it('does not touch Redis for an empty batch', async () => {
      await expect(manager.publishStreamEvents('op-1', [])).resolves.toEqual([]);
      expect(mockRedis.pipeline).not.toHaveBeenCalled();
    });

    it('reports the events stored before rejecting for the failed one, without leaking the payload', async () => {
      mockPipeline.exec.mockResolvedValue([
        [null, '1-0'],
        [replyError(), null],
        [null, '1-2'],
        [null, 1],
      ]);
      const stored: number[] = [];

      const error = await manager
        .publishStreamEvents('op-1', [event(0), event(1), event(2)], (i) => stored.push(i))
        .catch((e) => e);

      // Only the prefix before the failure is latched; event 2 is republished
      // after event 1 on retry rather than landing ahead of it.
      expect(stored).toEqual([0]);
      expect(error.message).toBe('OOM command not allowed');
      expect(error).not.toHaveProperty('command');
      expect(error.cause).toBeUndefined();
    });

    it('does not fail the batch when only the retention refresh failed', async () => {
      mockPipeline.exec.mockResolvedValue([
        [null, '1-0'],
        [new Error('expire failed'), null],
      ]);

      await expect(manager.publishStreamEvents('op-1', [event(0)])).resolves.toEqual(['1-0']);
    });

    it('rejects when the pipeline returned no reply', async () => {
      mockPipeline.exec.mockResolvedValue(null);

      await expect(manager.publishStreamEvents('op-1', [event(0)])).rejects.toThrow(
        'Stream publish pipeline returned no reply',
      );
    });
  });
});
