// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { isPageHeldBySingleWriter, leaveBlockedPageRoom } from '../singleWriter';

const { getActiveLock, getStoredPageSize, marker } = vi.hoisted(() => ({
  getActiveLock: vi.fn(),
  getStoredPageSize: vi.fn(),
  marker: {
    clearSingleWriter: vi.fn(),
    isSingleWriterMarked: vi.fn(),
    markSingleWriter: vi.fn(),
  },
}));

vi.mock('@/envs/app', () => ({
  appEnv: { AGENT_GATEWAY_SERVICE_TOKEN: 'token', AGENT_GATEWAY_URL: 'https://gateway.test' },
}));
vi.mock('@/server/services/redis', () => ({ redisService: { pageCollab: marker } }));
vi.mock('@/server/services/editLock', () => ({
  EditLockService: class {
    getActiveLock = getActiveLock;
  },
}));
vi.mock('../size', () => ({ getStoredPageSize }));

const SIZE = { bodyBytes: 600_000, limit: 524_288, plan: 'free', state: 'grace' };

describe('isPageHeldBySingleWriter', () => {
  beforeEach(() => vi.clearAllMocks());

  it('holds a page someone left its blocked room for while its edit lock is held', async () => {
    marker.isSingleWriterMarked.mockResolvedValue(true);
    getActiveLock.mockResolvedValue({ userId: 'u2' });

    await expect(isPageHeldBySingleWriter('doc_1')).resolves.toBe(true);
    expect(marker.clearSingleWriter).not.toHaveBeenCalled();
  });

  // The member finished: the next person to open the page may have a room again.
  it('lets the page go once nobody holds its edit lock', async () => {
    marker.isSingleWriterMarked.mockResolvedValue(true);
    getActiveLock.mockResolvedValue(undefined);

    await expect(isPageHeldBySingleWriter('doc_1')).resolves.toBe(false);
    expect(marker.clearSingleWriter).toHaveBeenCalledWith('doc_1');
  });

  it('never reads the lock of a page nobody left a room for', async () => {
    marker.isSingleWriterMarked.mockResolvedValue(false);

    await expect(isPageHeldBySingleWriter('doc_1')).resolves.toBe(false);
    expect(getActiveLock).not.toHaveBeenCalled();
  });
});

describe('leaveBlockedPageRoom', () => {
  let requests: { method: string; url: URL; headers: Headers }[];
  let answer: Response;

  beforeEach(() => {
    vi.clearAllMocks();
    requests = [];
    answer = Response.json({ ok: true });
    getStoredPageSize.mockResolvedValue(SIZE);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        // The marker is already set when the room tells everyone to leave.
        expect(marker.markSingleWriter).toHaveBeenCalledWith('doc_1');
        requests.push({
          headers: new Headers(init?.headers),
          method: init?.method ?? 'GET',
          url: new URL(String(input)),
        });
        return answer;
      }),
    );
  });

  it('drops the Loro room for the size limit and keeps the page out of rooms', async () => {
    await expect(leaveBlockedPageRoom({} as any, 'doc_1')).resolves.toEqual({ dropped: true });

    expect(requests).toHaveLength(1);
    const [drop] = requests;
    expect(drop.method).toBe('DELETE');
    expect(drop.url.pathname).toBe('/api/documents/room');
    expect(drop.url.searchParams.get('documentId')).toBe('doc_1');
    expect(drop.url.searchParams.get('reason')).toBe('too_large');
    expect(drop.headers.get('X-Room-Crdt')).toBe('loro');
    expect(drop.headers.get('Authorization')).toBe('Bearer token');
    expect(marker.clearSingleWriter).not.toHaveBeenCalled();
  });

  // The page is writable in the room again (a plan upgrade, a trim elsewhere).
  it('keeps a room that is no longer blocked and answers the page size', async () => {
    answer = Response.json({ code: 'ROOM_NOT_BLOCKED', ok: false }, { status: 409 });

    await expect(leaveBlockedPageRoom({} as any, 'doc_1')).resolves.toEqual({
      dropped: false,
      size: SIZE,
    });
    expect(marker.clearSingleWriter).toHaveBeenCalledWith('doc_1');
  });

  it('lifts the marker when the room cannot be reached', async () => {
    answer = new Response('down', { status: 503 });

    await expect(leaveBlockedPageRoom({} as any, 'doc_1')).rejects.toThrow();
    expect(marker.clearSingleWriter).toHaveBeenCalledWith('doc_1');
  });
});
