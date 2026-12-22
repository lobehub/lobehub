import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLoopClient } from './agentLoop';

vi.mock('@/business/client/trpc-headers', () => ({
  getBusinessTrpcHeaders: async () => ({ 'X-Workspace-Id': 'current' }),
}));
vi.mock('./_auth', () => ({
  createClientHeaders: () => new Headers({ 'X-Client-Version': 'test' }),
  createHeaderWithAuth: async () => ({ 'X-Client-Version': 'test' }),
}));

const fetchMock = vi.fn<typeof fetch>();
const accepted = { acceptedSeq: 26, duplicate: false, turnId: 'turn' };
const input = { commandId: 'command-a', generation: 1, kind: 'stop' as const };

describe('loop control client', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('loads the private input round and retries exactly one idempotent answer, scoped to the workspace', async () => {
    const client = createLoopClient('w');
    const request = {
      round: 3,
      version: 5,
      requests: { signIn: { mode: 'url', message: 'authorize', url: 'https://example.com/oauth' } },
    };
    fetchMock
      .mockResolvedValueOnce(Response.json(request))
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(Response.json({ accepted: true, duplicate: true, version: 6 }));
    expect(await client.toolInput('a/b')).toEqual(request);
    const answer = {
      round: 3,
      version: 5,
      commandId: 'input-3',
      responses: { signIn: { action: 'accept' as const } },
    };
    expect(await client.answer('a/b', answer)).toMatchObject({ duplicate: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe('/api/loop/v1/actions/a%2Fb/input');
      expect(new Headers(init?.headers).get('X-Workspace-Id')).toBe('w');
    }
    expect(fetchMock.mock.calls[0][1]?.body).toBeUndefined();
    expect(fetchMock.mock.calls[1][1]?.body).toBe(fetchMock.mock.calls[2][1]?.body);
    expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).toEqual(answer);
  });

  it('sends only fixed clock offsets, pinned to the submitting workspace', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
    const input = { requestMs: 4, responseMs: 17, terminalMs: 60, appliedMs: 62 };
    await createLoopClient('original').timing('op', input);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/loop/v1/views/op/timing');
    expect(init?.keepalive).toBe(true);
    expect(new Headers(init?.headers).get('X-Workspace-Id')).toBe('original');
    expect(JSON.parse(String(init?.body))).toEqual(input);
    expect(() =>
      createLoopClient(null).timing('op', { ...input, prompt: 'text' } as typeof input),
    ).toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['original', null])(
    'starts the keepalive fetch before pagehide returns (%s)',
    async (workspace) => {
      fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
      const input = { requestMs: 4, responseMs: 17, terminalMs: 60, exitMs: 65 };
      const result = createLoopClient(workspace).timing('op', input);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      expect(new Headers(init?.headers).get('X-Workspace-Id')).toBe(workspace);
      expect(new Headers(init?.headers).get('X-Client-Version')).toBe('test');
      expect(JSON.parse(String(init?.body))).toEqual(input);
      expect(init?.keepalive).toBe(true);
      await result;
    },
  );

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

  it('uses read-only, branch-scoped context endpoints and strips any draft text', async () => {
    const preview = {
      estimated: true,
      model: 'm/1',
      provider: 'p',
      window: 100,
      input: 12,
      remaining: 78,
      reserved: 10,
      sections: [],
    };
    const summary = { operationId: 'op/1', turnId: 't', generation: 1, historyRev: 5, preview };
    fetchMock
      .mockResolvedValueOnce(Response.json(preview))
      .mockResolvedValueOnce(Response.json(summary));
    const client = createLoopClient('workspace');
    const input = {
      agentId: 'a',
      model: 'm/1',
      provider: 'p',
      threadId: 'thread',
      topicId: 'topic',
      parentMessageId: 'a/selected',
      draft: 'private',
    };
    await expect(client.preview(input)).resolves.toEqual(preview);
    await expect(client.context('op/1')).resolves.toEqual(summary);
    expect(fetchMock.mock.calls[0][0]).toBe(
      '/api/loop/v1/context?agentId=a&model=m%2F1&provider=p&topicId=topic&threadId=thread&parentMessageId=a%2Fselected',
    );
    expect(fetchMock.mock.calls[1][0]).toBe('/api/loop/v1/context/op%2F1');
    for (const [, init] of fetchMock.mock.calls) {
      expect(init).toMatchObject({ method: 'GET', cache: 'no-store', body: undefined });
      expect(new Headers(init?.headers).get('X-Workspace-Id')).toBe('workspace');
    }
  });

  it('submits only branch, model and the protected retry boundary when compacting', async () => {
    const input = {
      agentId: 'agent',
      topicId: 'topic',
      model: 'm',
      provider: 'p',
      threadId: 'thread',
      beforeMessageId: 'failed-question',
      parentMessageId: 'selected',
    };
    const manualCompaction = {
      firstMessageId: 'first',
      lastMessageId: 'last',
      messageCount: 12,
      beforeTokens: 470,
      afterTokens: 90,
    };
    const payload = { ...input, prompt: 'draft', files: ['private'] };
    fetchMock.mockResolvedValueOnce(
      Response.json({
        applied: true,
        manualCompaction: { ...manualCompaction, prompt: 'private' },
      }),
    );
    await expect(createLoopClient('pinned').compact(payload)).resolves.toEqual({
      applied: true,
      manualCompaction,
    });
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/loop/v1/context/compact');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('X-Workspace-Id')).toBe('pinned');
    expect(JSON.parse(String(init?.body))).toEqual(input);
  });

  it.each([401, 403, 404, 409, 412, 502, 503, 504, 'disconnect'])(
    'does not replay manual compaction after %s',
    async (status) => {
      if (typeof status === 'number')
        fetchMock.mockResolvedValueOnce(new Response(null, { status }));
      else fetchMock.mockRejectedValueOnce(new TypeError('network'));
      await expect(
        createLoopClient().compact({ agentId: 'a', topicId: 't', model: 'm', provider: 'p' }),
      ).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('reads pending approvals only under the requested branch with no private payload', async () => {
    const client = createLoopClient('w');
    fetchMock
      .mockResolvedValueOnce(Response.json({ items: [], private: 'do not retain' }))
      .mockResolvedValueOnce(
        Response.json({ items: [{ operationId: 'other', action: { actionId: 'incomplete' } }] }),
      );
    await expect(client.actions('t/1', 'b?2')).resolves.toEqual({ items: [] });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/loop/v1/actions?topicId=t%2F1&threadId=b%3F2');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      body: undefined,
    });
    await expect(client.actions('topic')).rejects.toThrow();
    expect(fetchMock.mock.calls[1][0]).toBe('/api/loop/v1/actions?topicId=topic');
  });
  it.each([{}, { items: null }])('rejects a missing approval list %j', async (body) => {
    fetchMock.mockResolvedValueOnce(Response.json(body));
    await expect(createLoopClient().actions('topic')).rejects.toThrow();
  });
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
