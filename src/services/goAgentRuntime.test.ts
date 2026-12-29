import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTurnClient } from './goAgentRuntime';

const { rpc, scoped } = vi.hoisted(() => {
  const rpc = {
    claim: { mutate: vi.fn() },
    command: { mutate: vi.fn() },
    contextSummary: { query: vi.fn() },
    previewContext: { query: vi.fn() },
    receipt: { mutate: vi.fn() },
    threadRun: { query: vi.fn() },
    view: { query: vi.fn() },
  };
  return { rpc, scoped: vi.fn(() => ({ goAgentRuntime: rpc })) };
});
vi.mock('@/libs/trpc/client', () => ({ scopedLambdaClient: scoped }));
vi.mock('@/business/client/trpc-headers', () => ({
  getBusinessTrpcHeaders: async () => ({ 'X-Workspace-Id': 'current' }),
}));
vi.mock('./_auth', () => ({
  createHeaderWithAuth: async () => ({ 'X-Client-Version': 'test' }),
}));
vi.mock('./clientHeaders', () => ({
  createClientHeaders: () => new Headers({ 'X-Client-Version': 'test' }),
}));

const fetchMock = vi.fn<typeof fetch>();
const accepted = { turnId: 'turn' };
const input = { commandId: 'command-a', kind: 'stop' as const };

describe('turn control client', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('claims a call and hands its result in, each exactly as asked for again', async () => {
    const client = createTurnClient('w');
    const claim = { clientId: 'window', dispatchId: 'answer/0', turnId: 'turn' };
    const tool = {
      call: { apiName: 'read', arguments: '{}', identifier: 'files', toolCallId: 'call' },
      grant: 'grant',
    };
    rpc.claim.mutate
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(tool)
      .mockResolvedValueOnce(null);
    await expect(client.claim(claim)).resolves.toEqual(tool);
    await expect(client.claim(claim)).resolves.toBeNull();
    for (const [sent] of rpc.claim.mutate.mock.calls) expect(sent).toEqual(claim);

    const receipt = {
      dispatchId: 'answer/0',
      grant: 'grant',
      result: { content: 'text', success: true, toolCallId: 'call' },
      turnId: 'turn',
    };
    rpc.receipt.mutate.mockResolvedValueOnce({ taken: true });
    await expect(client.receipt(receipt)).resolves.toEqual({ taken: true });
    expect(rpc.receipt.mutate).toHaveBeenCalledWith(receipt, expect.anything());
    expect(scoped).toHaveBeenCalledWith('w');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends only fixed clock offsets, pinned to the submitting workspace', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
    const input = { requestMs: 4, responseMs: 17, terminalMs: 60, appliedMs: 62 };
    await createTurnClient('original').timing('op', input);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/agent-runtime/v1/views/op/timing');
    expect(init?.keepalive).toBe(true);
    expect(new Headers(init?.headers).get('X-Workspace-Id')).toBe('original');
    expect(JSON.parse(String(init?.body))).toEqual(input);
    expect(() =>
      createTurnClient(null).timing('op', { ...input, prompt: 'text' } as typeof input),
    ).toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['original', null])(
    'starts the keepalive fetch before pagehide returns (%s)',
    async (workspace) => {
      fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
      const input = { requestMs: 4, responseMs: 17, terminalMs: 60, exitMs: 65 };
      const result = createTurnClient(workspace).timing('op', input);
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
      await createTurnClient(workspace).command('turn', input);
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
    const client = createTurnClient('workspace');
    const input = {
      agentId: 'a',
      model: 'm/1',
      provider: 'p',
      threadId: 'thread',
      topicId: 'topic',
      draft: 'private',
    };
    await expect(client.preview(input)).resolves.toEqual(preview);
    await expect(client.context('op/1')).resolves.toEqual(summary);
    const { draft: _private, ...expected } = input;
    expect(rpc.previewContext.query).toHaveBeenCalledWith(expected, expect.anything());
    expect(rpc.contextSummary.query).toHaveBeenCalledWith('op/1', expect.anything());
  });

  it('reads the run of one thread, and refuses one that is not named consistently', async () => {
    const runningOperation = {
      agentId: 'agent',
      assistantMessageId: 'answer',
      engine: 'go-v1',
      generation: 1,
      operationId: 'op',
      threadId: 'thread',
      topicId: 'topic',
      turnId: 'op',
    };
    const client = createTurnClient('w');
    rpc.threadRun.query
      .mockResolvedValueOnce({ runningOperation })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ runningOperation: { ...runningOperation, turnId: 'other' } });
    const thread = { threadId: 'thread', topicId: 'topic' };
    await expect(client.threadRun(thread)).resolves.toEqual({ runningOperation });
    await expect(client.threadRun(thread)).resolves.toEqual({});
    await expect(client.threadRun(thread)).rejects.toThrow();
    expect(rpc.threadRun.query).toHaveBeenCalledWith(thread, expect.anything());
  });

  it('reuses the exact command after an ambiguous network response', async () => {
    rpc.command.mutate
      .mockRejectedValueOnce({ cause: new TypeError('connection closed') })
      .mockResolvedValueOnce(accepted);
    const result = await createTurnClient().command('turn', input);
    expect(result).toEqual(accepted);
    expect(rpc.command.mutate).toHaveBeenCalledTimes(2);
    for (const [sent] of rpc.command.mutate.mock.calls)
      expect(sent).toEqual({ turnId: 'turn', body: input });
  });
  it.each([403, 409])(
    'rejects status %s without retrying or leaking response details',
    async (httpStatus) => {
      rpc.view.query.mockRejectedValueOnce({ data: { httpStatus }, message: 'private details' });
      await expect(createTurnClient().view('op')).rejects.toMatchObject({
        status: httpStatus,
        message: expect.not.stringContaining('private'),
      });
      expect(rpc.view.query).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects a malformed snapshot and never replaces the operation with partial data', async () => {
    rpc.view.query.mockResolvedValueOnce({ operationId: 'op', viewSeq: 6 });
    await expect(createTurnClient().view('op')).rejects.toThrow();
    expect(rpc.view.query).toHaveBeenCalledWith('op', expect.anything());
  });
});
