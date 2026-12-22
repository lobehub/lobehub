import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLoopClient } from './agentLoop';

const { rpc, scoped } = vi.hoisted(() => {
  const rpc = {
    answerInput: { mutate: vi.fn() },
    getInput: { query: vi.fn() },
    command: { mutate: vi.fn() },
    compactContext: { mutate: vi.fn() },
    contextSummary: { query: vi.fn() },
    pendingActions: { query: vi.fn() },
    previewContext: { query: vi.fn() },
    view: { query: vi.fn() },
  };
  return { rpc, scoped: vi.fn(() => ({ agentLoop: rpc })) };
});
vi.mock('@/libs/trpc/client', () => ({ scopedLambdaClient: scoped }));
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
    vi.clearAllMocks();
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
    rpc.getInput.query.mockResolvedValueOnce(request);
    rpc.answerInput.mutate
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce({ accepted: true, duplicate: true, version: 6 });
    expect(await client.toolInput('a/b')).toEqual(request);
    const answer = {
      round: 3,
      version: 5,
      commandId: 'input-3',
      responses: { signIn: { action: 'accept' as const } },
    };
    expect(await client.answer('a/b', answer)).toMatchObject({ duplicate: true });
    expect(scoped).toHaveBeenCalledWith('w');
    expect(rpc.getInput.query).toHaveBeenCalledWith({ actionId: 'a/b' }, expect.anything());
    expect(rpc.answerInput.mutate).toHaveBeenCalledTimes(2);
    for (const [input] of rpc.answerInput.mutate.mock.calls)
      expect(input).toEqual({ actionId: 'a/b', body: answer });
    expect(fetchMock).not.toHaveBeenCalled();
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

  it.each(['original', null, undefined])(
    'pins the subscription workspace for a background operation (%s)',
    async (workspace) => {
      rpc.command.mutate.mockResolvedValueOnce(accepted);
      await createLoopClient(workspace).command('turn', input);
      expect(scoped).toHaveBeenCalledWith(workspace);
      expect(fetchMock).not.toHaveBeenCalled();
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
    rpc.previewContext.query.mockResolvedValueOnce(preview);
    rpc.contextSummary.query.mockResolvedValueOnce(summary);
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
    const { draft: _private, ...expected } = input;
    expect(rpc.previewContext.query).toHaveBeenCalledWith(expected, expect.anything());
    expect(rpc.contextSummary.query).toHaveBeenCalledWith('op/1', expect.anything());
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
    rpc.compactContext.mutate.mockResolvedValueOnce({
      applied: true,
      manualCompaction: { ...manualCompaction, prompt: 'private' },
    });
    await expect(createLoopClient('pinned').compact(payload)).resolves.toEqual({
      applied: true,
      manualCompaction,
    });
    expect(rpc.compactContext.mutate).toHaveBeenCalledWith(input, expect.anything());
    expect(scoped).toHaveBeenCalledWith('pinned');
  });

  it.each([401, 403, 404, 409, 412, 502, 503, 504, 'disconnect'])(
    'does not replay manual compaction after %s',
    async (status) => {
      rpc.compactContext.mutate.mockRejectedValueOnce(
        typeof status === 'number' ? { data: { httpStatus: status } } : new TypeError('network'),
      );
      await expect(
        createLoopClient().compact({ agentId: 'a', topicId: 't', model: 'm', provider: 'p' }),
      ).rejects.toThrow();
      expect(rpc.compactContext.mutate).toHaveBeenCalledTimes(1);
    },
  );

  it('reads pending approvals only under the requested branch with no private payload', async () => {
    const client = createLoopClient('w');
    rpc.pendingActions.query
      .mockResolvedValueOnce({ items: [], private: 'do not retain' })
      .mockResolvedValueOnce({
        items: [{ operationId: 'other', action: { actionId: 'incomplete' } }],
      });
    await expect(client.actions('t/1', 'b?2')).resolves.toEqual({ items: [] });
    expect(rpc.pendingActions.query).toHaveBeenCalledWith(
      { topicId: 't/1', threadId: 'b?2' },
      expect.anything(),
    );
    await expect(client.actions('topic')).rejects.toThrow();
  });
  it.each([{}, { items: null }])('rejects a missing approval list %j', async (body) => {
    rpc.pendingActions.query.mockResolvedValueOnce(body);
    await expect(createLoopClient().actions('topic')).rejects.toThrow();
  });
  it('reuses the exact command after an ambiguous network response', async () => {
    rpc.command.mutate
      .mockRejectedValueOnce({ cause: new TypeError('connection closed') })
      .mockResolvedValueOnce({ ...accepted, duplicate: true });
    const result = await createLoopClient().command('turn', input);
    expect(result.duplicate).toBe(true);
    expect(rpc.command.mutate).toHaveBeenCalledTimes(2);
    for (const [sent] of rpc.command.mutate.mock.calls)
      expect(sent).toEqual({ turnId: 'turn', body: input });
  });
  it.each([403, 409])(
    'rejects status %s without retrying or leaking response details',
    async (httpStatus) => {
      rpc.view.query.mockRejectedValueOnce({ data: { httpStatus }, message: 'private details' });
      await expect(createLoopClient().view('op')).rejects.toMatchObject({
        status: httpStatus,
        message: expect.not.stringContaining('private'),
      });
      expect(rpc.view.query).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects a malformed snapshot and never replaces the operation with partial data', async () => {
    rpc.view.query.mockResolvedValueOnce({ operationId: 'op', viewSeq: 6 });
    await expect(createLoopClient().view('op')).rejects.toThrow();
    expect(rpc.view.query).toHaveBeenCalledWith('op', expect.anything());
  });
});
