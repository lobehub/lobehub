import type { Transport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushCancellationsOnClose } from './cancellation';
import { MCPClient } from './client';

const cancellation = (requestId: number) => ({
  jsonrpc: '2.0' as const,
  method: 'notifications/cancelled',
  params: { requestId },
});

describe('MCP cancellation during transport teardown', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits only for cancellation notifications and clears the deadline after failed delivery', async () => {
    vi.useFakeTimers();
    const close = vi.fn(async () => {});
    let reject!: (error: Error) => void;
    const send = vi.fn(
      () =>
        new Promise<void>((_, fail) => {
          reject = fail;
        }),
    );
    const transport: Transport = { send, close, start: async () => {} };
    flushCancellationsOnClose(transport);
    flushCancellationsOnClose(transport);
    void transport.send({ jsonrpc: '2.0', method: 'tools/call', id: 1 });
    const write = transport.send(cancellation(1));
    const done = transport.close();
    expect(close).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    reject(new Error('offline'));
    await expect(write).rejects.toThrow('offline');
    await done;
    expect(close).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds teardown by one deadline when concurrent cancellation sends never settle', async () => {
    vi.useFakeTimers();
    const close = vi.fn(async () => {});
    const send = vi.fn(() => new Promise<void>(() => {}));
    const transport: Transport = { send, close, start: async () => {} };
    flushCancellationsOnClose(transport);
    void transport.send(cancellation(1));
    void transport.send(cancellation(2));
    const done = transport.close();
    await vi.advanceTimersByTimeAsync(249);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(send).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('which clients wait for a cancellation', () => {
  it.each([
    ['a single dispatch', { signal: new AbortController().signal }, true],
    ['any other session', undefined, false],
  ])('%s', async (_, singleDispatch, waits) => {
    const client = new MCPClient(
      { args: [], command: 'lobe-mcp-missing-command', name: 'missing', type: 'stdio' },
      { singleDispatch },
    );
    await expect(client.initialize()).rejects.toThrow();
    expect(Object.hasOwn((client as any).transport, 'close')).toBe(waits);
    await client.disconnect().catch(() => {});
  });
});
