import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MCPClient } from '@/libs/mcp';

import { McpSessionPool } from './sessionPool';

const fresh = () => ({ disconnect: vi.fn(async () => {}) }) as unknown as MCPClient;
afterEach(() => {
  vi.useRealTimers();
});

describe('MCP session leases', () => {
  it('deduplicates startup and keeps an idle session for the next call', async () => {
    vi.useFakeTimers();
    const pool = new McpSessionPool();
    const open = vi.fn(async () => fresh());
    const [a, b] = await Promise.all([pool.acquire('key', open), pool.acquire('key', open)]);
    expect(a).toBe(b);
    pool.release(a);
    pool.release(b);
    // A stdio server or a stateful remote session outlives the call that opened it.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(await pool.acquire('key', open)).toBe(a);
    expect(open).toHaveBeenCalledTimes(1);
    expect(a.disconnect).not.toHaveBeenCalled();
  });

  it('neither refuses nor evicts sessions as more principals connect', async () => {
    const pool = new McpSessionPool();
    const first = await pool.acquire('0', async () => fresh());
    pool.release(first);
    const held = [];
    for (let i = 1; i <= 200; i++) held.push(await pool.acquire(`${i}`, async () => fresh()));
    expect(await pool.acquire('0', async () => fresh())).toBe(first);
    expect(first.disconnect).not.toHaveBeenCalled();
    expect(new Set(held).size).toBe(200);
  });

  it('retiring a stale session cannot remove the new generation', async () => {
    const pool = new McpSessionPool();
    const open = async () => fresh();
    await expect(
      pool.acquire('x', async () => {
        throw new Error('offline');
      }),
    ).rejects.toThrow('offline');
    const a = await pool.acquire('x', open);
    const b = await pool.acquire('x', open);
    pool.release(a, true);
    const c = await pool.acquire('x', open);
    expect(c).not.toBe(a);
    expect(a.disconnect).not.toHaveBeenCalled();
    pool.release(b, true);
    expect(a.disconnect).toHaveBeenCalledOnce();
    expect([...pool.values()]).toEqual([c]);
    pool.release(c);
    expect(c.disconnect).not.toHaveBeenCalled();
  });
});
