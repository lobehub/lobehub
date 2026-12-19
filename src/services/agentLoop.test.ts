import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLoopClient } from './agentLoop';

vi.mock('@/business/client/trpc-headers', () => ({
  getBusinessTrpcHeaders: async () => ({ 'X-Workspace-Id': 'current' }),
}));
vi.mock('./_auth', () => ({ createHeaderWithAuth: async () => ({ 'X-Client-Version': 'test' }) }));

const fetchMock = vi.fn<typeof fetch>();
const accepted = { acceptedSeq: 26, duplicate: false, turnId: 'turn' };
const input = { commandId: 'command-a', generation: 1, kind: 'stop' as const };

describe('loop control client', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['original', 'original'],
    [null, null],
    [undefined, 'current'],
  ] as const)(
    'pins the subscription workspace for a background operation (%s)',
    async (workspace, expected) => {
      fetchMock.mockResolvedValueOnce(Response.json(accepted));
      await createLoopClient(workspace).command('turn', input);
      const headers = new Headers(fetchMock.mock.calls[0][1]?.headers);
      expect(headers.get('X-Workspace-Id')).toBe(expected);
      expect(headers.get('X-Client-Version')).toBe('test');
    },
  );

  it('reuses the exact command after an ambiguous network response', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('connection closed'))
      .mockResolvedValueOnce(Response.json({ ...accepted, duplicate: true }));
    const result = await createLoopClient().command('turn', input);
    expect(result.duplicate).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe('/api/loop/v1/turns/turn/commands');
      expect(JSON.parse(String(init?.body))).toEqual(input);
    }
  });
  it('rejects unauthorized snapshots without retrying or leaking response details', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'private details' }, { status: 403 }));
    await expect(createLoopClient().view('op')).rejects.toMatchObject({ status: 403 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('rejects a malformed snapshot and never replaces the operation with partial data', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ operationId: 'op', viewSeq: 6 }));
    await expect(createLoopClient().view('op')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/loop/v1/views/op',
      expect.objectContaining({ cache: 'no-store', method: 'GET' }),
    );
  });
});
