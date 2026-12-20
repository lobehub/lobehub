import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MCPClient } from '@/libs/mcp';

import { McpSessionPool } from './sessionPool';

const fresh = () => ({ disconnect: vi.fn(async () => {}) }) as unknown as MCPClient;
afterEach(() => {
  vi.useRealTimers();
});

describe('MCP session leases', () => {
  it('deduplicates startup and releases only after all users finish and the session idles', async () => {
    vi.useFakeTimers();
    const pool = new McpSessionPool(1, 50);
    const open = vi.fn(async () => fresh());
    const [a, b] = await Promise.all([pool.acquire('key', open), pool.acquire('key', open)]);
    expect(a).toBe(b);
    expect(open).toHaveBeenCalledTimes(1);
    pool.release(a);
    await vi.advanceTimersByTimeAsync(100);
    expect(a.disconnect).not.toHaveBeenCalled();
    await expect(pool.acquire('other', open)).rejects.toThrow('limit');
    pool.release(b);
    await vi.advanceTimersByTimeAsync(49);
    const c = await pool.acquire('key', open);
    expect(c).toBe(a);
    pool.release(c);
    await vi.advanceTimersByTimeAsync(51);
    expect(a.disconnect).toHaveBeenCalledTimes(1);
    expect([...pool.values()]).toEqual([]);
  });

  it('retiring a stale session cannot remove the new generation', async () => {
    const pool = new McpSessionPool(1);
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
    const d = await pool.acquire('y', open);
    expect(c.disconnect).toHaveBeenCalledOnce();
    pool.release(d, true);
  });
});
