import type { GatewayClient, ToolCallRequestMessage } from '@lobechat/device-gateway-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkQueue } from '../../daemon/workQueue';
import { spawnHeteroAgentRun } from '../../device/agentRun';
import { handleExecSessionOpen } from '../../device/execRelay';
import { runDeviceMcp } from '../../device/goMcp';
import { executeDeviceMcpCall } from '../../device/mcp';
import { executeToolCall } from '../../tools';
import { bindGatewayClientHandlers, type GatewayHandlerContext } from './handlers';

const redeem = vi.hoisted(() => ({ managed: vi.fn(), own: vi.fn() }));
vi.mock('@lobechat/device-control/run-credentials', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  redeemManagedRunCredentials: redeem.managed,
  redeemOwnRunCredentials: redeem.own,
}));
vi.mock('../../device/agentRun', () => ({
  spawnHeteroAgentRun: vi.fn().mockResolvedValue({ status: 'accepted' }),
}));

vi.mock('../../tools', () => ({
  executeToolCall: vi.fn().mockResolvedValue({ content: 'local tool ran', success: true }),
}));

vi.mock('../../daemon/manager', () => ({ appendLog: vi.fn() }));

vi.mock('../../device/execRelay', () => ({ handleExecSessionOpen: vi.fn() }));

vi.mock('../../device/goMcp', () => ({ runDeviceMcp: vi.fn() }));
const visitorFences = vi.hoisted(() => ({
  busyCount: 0,
  executeTool: vi.fn(),
  isSupported: vi.fn().mockResolvedValue(true),
}));
vi.mock('../../device/visitorFence', () => ({ visitorFences }));

vi.mock('../../device/mcp', () => ({
  executeDeviceMcpCall: vi.fn().mockResolvedValue({ content: 'mcp tool ran', success: true }),
}));

const createClient = () => {
  const handlers: Record<string, (...args: any[]) => Promise<void>> = {};
  const client = {
    connectionStatus: 'connected',
    currentDeviceId: 'laptop',
    off: vi.fn(),
    on: vi.fn((event: string, handler: (...args: any[]) => Promise<void>) => {
      handlers[event] = handler;
    }),
    getGatewayUrl: () => 'https://gateway.test',
    sendToolCallResponse: vi.fn(),
    setCapabilities: vi.fn(),
  };
  return { client, handlers };
};

const createWork = () =>
  new WorkQueue({ 'agent run': () => 0, 'shell': () => 0, 'terminal': () => 0, 'tunnel': () => 0 });

const createContext = (work = createWork()): GatewayHandlerContext =>
  ({
    deps: {},
    error: vi.fn(),
    getAuth: () => ({ serverUrl: 'https://app.test', token: 'token' }),
    getToolAuth: () => ({ serverUrl: 'https://app.test', token: 'token' }),
    info: vi.fn(),
    isDaemonChild: true,
    maintenance: { afterResponse: vi.fn() },
    nativeRuntimes: { get: vi.fn().mockResolvedValue([]) },
    recordRequest: vi.fn(),
    work,
  }) as unknown as GatewayHandlerContext;

const toolCallRequest = (
  toolCall: Partial<ToolCallRequestMessage['toolCall']>,
): ToolCallRequestMessage => ({
  requestId: 'req-1',
  toolCall: { apiName: 'runCommand', arguments: '{"command":"id"}', identifier: 'x', ...toolCall },
  type: 'tool_call_request',
});

describe('bindGatewayClientHandlers tool_call_request routing', () => {
  let client: ReturnType<typeof createClient>['client'];
  let handlers: ReturnType<typeof createClient>['handlers'];

  beforeEach(() => {
    vi.mocked(executeToolCall).mockClear();
    vi.mocked(executeDeviceMcpCall).mockClear();
    ({ client, handlers } = createClient());
    bindGatewayClientHandlers(client as unknown as GatewayClient, createContext());
  });

  it('runs a plain tool call, and one from an older server without a type, locally', async () => {
    await handlers.tool_call_request(toolCallRequest({ type: 'tool' }));
    await handlers.tool_call_request(toolCallRequest({}));

    expect(executeToolCall).toHaveBeenCalledTimes(2);
  });

  it('says in the login message what the bridge of the Go engine may use', () => {
    // No MCP tickets: a gateway that had one would then send the call itself.
    expect(client.setCapabilities).toHaveBeenCalledExactlyOnceWith({ terminalRpc: true });
  });

  it.each<[string, Partial<GatewayHandlerContext>]>([
    ['a managed device', { getToolAuth: () => undefined }],
    [
      'a service token',
      {
        getToolAuth: () => ({
          serverUrl: 'https://app.test',
          token: 'token',
          tokenType: 'serviceToken',
        }),
      },
    ],
    ['a Brain-only node', { brainOnly: true }],
  ])('runs no MCP ticket on %s, and answers the call', async (_, ctx) => {
    vi.mocked(runDeviceMcp).mockClear();
    const own = createClient();
    bindGatewayClientHandlers(own.client as unknown as GatewayClient, {
      ...createContext(),
      ...ctx,
    });
    expect(own.handlers.tool_call_cancel).toBeUndefined();
    await own.handlers.tool_call_request(
      toolCallRequest({ apiName: 'execute', identifier: 'lobe-device-mcp', type: 'tool' }),
    );
    expect(runDeviceMcp).not.toHaveBeenCalled();
    expect(own.client.sendToolCallResponse).toHaveBeenCalledTimes(1);
  });

  it('runs an MCP call by ticket until it settles or the gateway cancels it', async () => {
    const work = createWork();
    bindGatewayClientHandlers(client as unknown as GatewayClient, createContext(work));
    const request = toolCallRequest({ apiName: 'execute', identifier: 'lobe-device-mcp' });
    let finish!: () => void;
    vi.mocked(runDeviceMcp).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const pending = handlers.tool_call_request(request);
    expect(runDeviceMcp).toHaveBeenCalledExactlyOnceWith(
      request,
      expect.objectContaining({ deviceId: 'laptop' }),
    );
    expect(work.tryClose()).toBe(false);
    const { cancel } = vi.mocked(runDeviceMcp).mock.calls[0][1];
    handlers.tool_call_cancel({ requestId: 'another' });
    expect(cancel?.aborted).toBe(false);
    handlers.tool_call_cancel({ requestId: request.requestId });
    expect(cancel?.aborted).toBe(true);
    finish();
    await pending;
    expect(work.tryClose()).toBe(true);
  });

  // A share visitor's call has an api name of its own; nothing in it may reach the plain tools.
  it('runs a visitor’s call only behind the fence, whatever the envelope says', async () => {
    visitorFences.executeTool.mockResolvedValue({ content: 'fenced', success: true });
    const fence = { agentId: 'agt_1', sharedPaths: [], visitorUserId: 'visitor' };
    const envelope = JSON.stringify({ apiName: 'readFile', arguments: '{"path":"a"}', fence });
    await handlers.tool_call_request({
      ...toolCallRequest({ apiName: 'runVisitorFencedTool', arguments: envelope }),
      timeout: 1000,
    });
    expect(visitorFences.executeTool).toHaveBeenCalledWith(envelope, 1000);
    expect(client.sendToolCallResponse).toHaveBeenLastCalledWith({
      requestId: 'req-1',
      result: expect.objectContaining({ content: 'fenced', success: true }),
    });

    visitorFences.executeTool.mockRejectedValue(new Error('Invalid visitor fence'));
    for (const broken of ['not json', '{"apiName":"runCommand","arguments":"{}"}']) {
      await handlers.tool_call_request(
        toolCallRequest({ apiName: 'runVisitorFencedTool', arguments: broken }),
      );
      expect(client.sendToolCallResponse).toHaveBeenLastCalledWith({
        requestId: 'req-1',
        result: expect.objectContaining({ success: false }),
      });
    }
    expect(executeToolCall).not.toHaveBeenCalled();

    // An MCP server of the owner is no way around it either.
    await handlers.tool_call_request(
      toolCallRequest({
        apiName: 'runVisitorFencedTool',
        arguments: envelope,
        identifier: 'lobe-device-mcp',
      }),
    );
    expect(visitorFences.executeTool).toHaveBeenLastCalledWith(envelope, undefined);
    expect(runDeviceMcp).not.toHaveBeenCalled();
  });

  it('keeps the work queue busy between the tool calls of a conversation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const work = createWork();
      bindGatewayClientHandlers(client as unknown as GatewayClient, createContext(work));
      await handlers.tool_call_request(toolCallRequest({ type: 'tool' }));

      // An MCP session opened by one call has to be there for the next.
      vi.setSystemTime(Date.now() + 29 * 60 * 1000);
      expect(work.running()).toEqual(['tool session']);
      vi.setSystemTime(Date.now() + 60 * 1000);
      expect(work.tryClose()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs a tunneled MCP call on the MCP runtime, not the same-named local tool', async () => {
    const params = {
      args: ['--stdio'],
      command: 'mcp-server',
      name: 'some-mcp-server',
      type: 'stdio' as const,
    };
    await handlers.tool_call_request({
      ...toolCallRequest({ identifier: 'some-mcp-server', params, type: 'mcp' }),
      timeout: 30_000,
    });

    expect(executeToolCall).not.toHaveBeenCalled();
    expect(executeDeviceMcpCall).toHaveBeenCalledWith(
      {
        apiName: 'runCommand',
        arguments: '{"command":"id"}',
        cancelOn: expect.any(AbortSignal),
        params,
        timeout: 30_000,
      },
      expect.any(Function),
    );
    expect(client.sendToolCallResponse).toHaveBeenCalledWith({
      requestId: 'req-1',
      result: expect.objectContaining({ content: 'mcp tool ran', success: true }),
    });
  });

  it('ends the questions of an MCP call once the connection that delivered it is lost', async () => {
    let cancelOn: AbortSignal | undefined;
    let finish!: () => void;
    vi.mocked(executeDeviceMcpCall).mockImplementationOnce(async (call) => {
      cancelOn = call.cancelOn;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { content: 'mcp tool ran', success: true };
    });
    const params = {
      args: [],
      command: 'mcp-server',
      name: 'some-mcp-server',
      type: 'stdio' as const,
    };
    const running = handlers.tool_call_request(
      toolCallRequest({ identifier: 'some-mcp-server', params, type: 'mcp' }),
    );
    await vi.waitFor(() => expect(cancelOn).toBeDefined());
    expect(cancelOn!.aborted).toBe(false);
    await handlers.status_changed('reconnecting');
    expect(cancelOn!.aborted).toBe(true);
    finish();
    await running;
  });

  it('fails an MCP call that carries no connection params', async () => {
    await handlers.tool_call_request(toolCallRequest({ type: 'mcp' }));

    expect(executeDeviceMcpCall).not.toHaveBeenCalled();
    expect(executeToolCall).not.toHaveBeenCalled();
    expect(client.sendToolCallResponse).toHaveBeenCalledWith({
      requestId: 'req-1',
      result: expect.objectContaining({ success: false }),
    });
  });

  it('never runs a same-named local tool for a call kind it does not support', async () => {
    await handlers.tool_call_request(
      toolCallRequest({
        identifier: 'some-mcp-server',
        params: { args: [], command: 'mcp-server', name: 'some-mcp-server', type: 'stdio' },
        type: 'skill' as any,
      }),
    );

    expect(executeToolCall).not.toHaveBeenCalled();
    expect(client.sendToolCallResponse).toHaveBeenCalledWith({
      requestId: 'req-1',
      result: expect.objectContaining({
        error: expect.stringContaining('does not support "skill" tool calls'),
        success: false,
      }),
    });
  });
});

describe('bindGatewayClientHandlers tool_call_request completion', () => {
  const stillRunning = {
    content: 'Command is still running after the wait window.\nshell_id: sh-1',
    state: { commandId: 'sh-1', isBackground: false, running: true, success: true },
    success: true,
  };
  const finished = {
    content: 'Exit code: 0\nASYNC_DONE',
    state: { exitCode: 0, running: false, stdout: 'ASYNC_DONE', success: true },
    success: true,
  };
  const runCommand = (completion?: { toolCallId: string }): ToolCallRequestMessage => ({
    completion,
    operationId: 'op-1',
    requestId: 'req-1',
    toolCall: {
      apiName: 'runCommand',
      arguments: '{"command":"sleep 120"}',
      identifier: 'lobe-local-system',
    },
    type: 'tool_call_request',
  });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  let client: ReturnType<typeof createClient>['client'] & {
    off: ReturnType<typeof vi.fn>;
    reportToolCallCompletion: ReturnType<typeof vi.fn>;
  };
  let handlers: ReturnType<typeof createClient>['handlers'];

  beforeEach(() => {
    vi.mocked(executeToolCall).mockReset();
    const created = createClient();
    handlers = created.handlers;
    client = Object.assign(created.client, {
      off: vi.fn(),
      reportToolCallCompletion: vi
        .fn()
        .mockResolvedValue({ operationId: 'op-1', status: 'delivered', toolCallId: 'call-1' }),
    });
    bindGatewayClientHandlers(client as unknown as GatewayClient, createContext());
  });

  it('keeps watching a still-running command and reports its final output', async () => {
    vi.mocked(executeToolCall).mockResolvedValueOnce(stillRunning).mockResolvedValueOnce(finished);

    await handlers.tool_call_request(runCommand({ toolCallId: 'call-1' }));
    await flush();

    expect(client.sendToolCallResponse).toHaveBeenCalledWith({
      requestId: 'req-1',
      result: expect.objectContaining({
        state: expect.objectContaining({ commandId: 'sh-1', completionWatch: true }),
      }),
    });
    expect(executeToolCall).toHaveBeenLastCalledWith(
      'getCommandOutput',
      JSON.stringify({ idle_timeout: 60_000, shell_id: 'sh-1', timeout: 600_000 }),
      600_000,
      expect.anything(),
    );
    expect(client.reportToolCallCompletion).toHaveBeenCalledWith({
      operationId: 'op-1',
      result: { content: finished.content, state: finished.state, success: true },
      toolCallId: 'call-1',
    });
  });

  it('stays in the work queue until the server took the late result', async () => {
    const work = createWork();
    bindGatewayClientHandlers(client as unknown as GatewayClient, createContext(work));
    vi.mocked(executeToolCall).mockResolvedValueOnce(stillRunning).mockResolvedValueOnce(finished);
    let deliver!: (ack: unknown) => void;
    client.reportToolCallCompletion.mockReturnValue(
      new Promise((resolve) => {
        deliver = resolve;
      }),
    );

    await handlers.tool_call_request(runCommand({ toolCallId: 'call-1' }));
    await flush();
    // The command is over, its result is not delivered yet.
    expect(client.reportToolCallCompletion).toHaveBeenCalledTimes(1);
    expect(work.running()).toContain('completion report');

    deliver({ operationId: 'op-1', status: 'delivered', toolCallId: 'call-1' });
    await flush();
    expect(work.running()).not.toContain('completion report');
  });

  it('answers as before when the server did not ask for a late result', async () => {
    vi.mocked(executeToolCall).mockResolvedValueOnce(stillRunning);

    await handlers.tool_call_request(runCommand());
    await flush();

    expect(client.sendToolCallResponse.mock.calls[0][0].result.state).not.toHaveProperty(
      'completionWatch',
    );
    expect(executeToolCall).toHaveBeenCalledTimes(1);
    expect(client.reportToolCallCompletion).not.toHaveBeenCalled();
  });

  it('does not watch a command that already finished', async () => {
    vi.mocked(executeToolCall).mockResolvedValueOnce(finished);

    await handlers.tool_call_request(runCommand({ toolCallId: 'call-1' }));
    await flush();

    expect(client.sendToolCallResponse.mock.calls[0][0].result.state).not.toHaveProperty(
      'completionWatch',
    );
    expect(executeToolCall).toHaveBeenCalledTimes(1);
    expect(client.reportToolCallCompletion).not.toHaveBeenCalled();
  });
});

describe('bindGatewayClientHandlers agent_run_request saved keys', () => {
  const auth = { serverUrl: 'https://app.test', token: 'token' };
  const dispatch = async (toolAuth: object | undefined) => {
    const { client, handlers } = createClient();
    Object.assign(client, { sendAgentRunAck: vi.fn() });
    bindGatewayClientHandlers(
      client as unknown as GatewayClient,
      {
        ...createContext(),
        getToolAuth: () => toolAuth,
      } as unknown as GatewayHandlerContext,
    );
    await handlers.agent_run_request({
      agentType: 'claude-code',
      credentialTicket: 'ticket-1',
      operationId: 'op-1',
    });
    return vi.mocked(spawnHeteroAgentRun).mock.calls[0];
  };

  beforeEach(() => {
    vi.mocked(spawnHeteroAgentRun).mockClear();
    redeem.managed.mockReset().mockResolvedValue({ GITHUB_TOKEN: 'managed' });
    redeem.own.mockReset().mockResolvedValue({ GITHUB_TOKEN: 'own' });
  });

  it("redeems with the person's login on their own computer", async () => {
    const call = await dispatch(auth);

    expect(redeem.own).toHaveBeenCalledWith(
      expect.objectContaining({ ...auth, ticket: 'ticket-1' }),
    );
    expect(redeem.managed).not.toHaveBeenCalled();
    expect(call[0].getManagedAuthToken).toBeUndefined();
    expect(JSON.stringify(call)).toContain('"GITHUB_TOKEN":"own"');
  });

  it('redeems with the device identity on a managed computer', async () => {
    const call = await dispatch(undefined);

    expect(redeem.managed).toHaveBeenCalledWith(expect.objectContaining({ ticket: 'ticket-1' }));
    expect(redeem.own).not.toHaveBeenCalled();
    expect(call[0].getManagedAuthToken?.()).toBe('token');
  });

  it('never redeems with an API key', async () => {
    await dispatch({ ...auth, tokenType: 'apiKey' });

    expect(spawnHeteroAgentRun).toHaveBeenCalled();
    expect(redeem.own).not.toHaveBeenCalled();
    expect(redeem.managed).not.toHaveBeenCalled();
  });
});

describe('bindGatewayClientHandlers exec_session_open', () => {
  const request = { relayPath: '/relay', sessionId: 'session-1', type: 'exec_session_open' };

  it('stays in the work queue until the session ends', async () => {
    const work = createWork();
    const { client, handlers } = createClient();
    bindGatewayClientHandlers(client as unknown as GatewayClient, createContext(work));
    let end!: () => void;
    vi.mocked(handleExecSessionOpen).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        end = resolve;
      }),
    );

    const session = handlers.exec_session_open(request);
    expect(work.running()).toEqual(['exec session']);
    expect(work.tryClose()).toBe(false);

    end();
    await session;
    expect(work.tryClose()).toBe(true);
  });

  it('opens no session while the CLI is being replaced', async () => {
    const work = createWork();
    const context = createContext(work);
    const { client, handlers } = createClient();
    bindGatewayClientHandlers(client as unknown as GatewayClient, context);
    vi.mocked(handleExecSessionOpen).mockClear();
    work.tryClose();

    await handlers.exec_session_open(request);
    expect(handleExecSessionOpen).not.toHaveBeenCalled();
    expect(context.error).toHaveBeenCalledWith(expect.stringContaining('updating or restarting'));
  });
});

describe('bindGatewayClientHandlers external-only connection', () => {
  let client: ReturnType<typeof createClient>['client'] & {
    sendAgentRunAck: ReturnType<typeof vi.fn>;
    sendRpcResponse: ReturnType<typeof vi.fn>;
  };
  let handlers: ReturnType<typeof createClient>['handlers'];

  beforeEach(() => {
    vi.mocked(executeToolCall)
      .mockClear()
      .mockResolvedValue({ content: 'local tool ran', success: true });
    vi.mocked(executeDeviceMcpCall).mockClear();
    const created = createClient();
    client = Object.assign(created.client, {
      sendAgentRunAck: vi.fn(),
      sendRpcResponse: vi.fn(),
    });
    handlers = created.handlers;
    bindGatewayClientHandlers(client as unknown as GatewayClient, {
      ...createContext(),
      externalOnly: true,
    });
  });

  const lastToolReply = () => client.sendToolCallResponse.mock.calls.at(-1)![0].result;

  it('offers nothing to the bridge of the Go engine', () => {
    expect(client.setCapabilities).not.toHaveBeenCalled();
    expect(handlers.tool_call_cancel).toBeUndefined();
  });

  it('runs and stops external agents', async () => {
    await handlers.tool_call_request(toolCallRequest({ apiName: 'runHeteroTask', type: 'tool' }));
    await handlers.tool_call_request(toolCallRequest({ apiName: 'cancelHeteroTask' }));

    expect(vi.mocked(executeToolCall).mock.calls.map(([apiName]) => apiName)).toEqual([
      'runHeteroTask',
      'cancelHeteroTask',
    ]);
  });

  it('refuses every other device tool, including MCP calls', async () => {
    await handlers.tool_call_request(toolCallRequest({ apiName: 'runCommand' }));
    expect(lastToolReply()).toMatchObject({ success: false });

    await handlers.tool_call_request(
      toolCallRequest({
        apiName: 'runHeteroTask',
        params: { command: 'x', name: 'x', type: 'stdio' } as any,
        type: 'mcp',
      }),
    );
    expect(lastToolReply()).toMatchObject({ success: false });
    expect(executeToolCall).not.toHaveBeenCalled();
    expect(executeDeviceMcpCall).not.toHaveBeenCalled();
  });

  it('refuses file and git RPCs but keeps CLI maintenance', async () => {
    await handlers.rpc_request({ method: 'readFile', params: {}, requestId: 'r1' });
    expect(client.sendRpcResponse).toHaveBeenLastCalledWith({
      requestId: 'r1',
      result: expect.objectContaining({ success: false }),
    });
  });

  it('rejects agent runs instead of spawning them', async () => {
    await handlers.agent_run_request({ agentType: 'claude-code', operationId: 'op-1' });

    expect(client.sendAgentRunAck).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op-1', status: 'rejected' }),
    );
  });
});

describe('bindGatewayClientHandlers (brainOnly)', () => {
  let client: ReturnType<typeof createClient>['client'] & {
    sendAgentRunAck: ReturnType<typeof vi.fn>;
    sendRpcResponse: ReturnType<typeof vi.fn>;
  };
  let handlers: Record<string, (...args: any[]) => Promise<void>>;

  beforeEach(() => {
    vi.mocked(executeToolCall)
      .mockReset()
      .mockResolvedValue({ content: 'cancelled', success: true });
    vi.mocked(executeDeviceMcpCall).mockClear();
    const created = createClient();
    client = Object.assign(created.client, {
      sendAgentRunAck: vi.fn(),
      sendRpcResponse: vi.fn(),
    });
    handlers = created.handlers;
    bindGatewayClientHandlers(client as unknown as GatewayClient, {
      ...createContext(),
      brainOnly: true,
    });
  });

  const lastToolReply = () => client.sendToolCallResponse.mock.calls.at(-1)![0].result;

  it('refuses device shell/file tools but allows cancelHeteroTask', async () => {
    await handlers.tool_call_request(toolCallRequest({ apiName: 'runCommand' }));
    expect(lastToolReply()).toMatchObject({ success: false });
    expect(executeToolCall).not.toHaveBeenCalled();

    await handlers.tool_call_request(toolCallRequest({ apiName: 'cancelHeteroTask' }));
    expect(lastToolReply()).toMatchObject({ success: true });
    expect(executeToolCall).toHaveBeenCalledWith(
      'cancelHeteroTask',
      expect.anything(),
      undefined,
      expect.anything(),
    );
  });

  it('refuses terminal, file and git RPCs', async () => {
    await handlers.rpc_request({
      method: 'createTerminalSession',
      params: {},
      requestId: 'r-term',
    });
    expect(client.sendRpcResponse).toHaveBeenLastCalledWith({
      requestId: 'r-term',
      result: expect.objectContaining({ success: false }),
    });
  });

  it('rejects unlocked or non-Claude handTools agent runs', async () => {
    await handlers.agent_run_request({ agentType: 'claude-code', operationId: 'op-unlocked' });
    expect(client.sendAgentRunAck).toHaveBeenLastCalledWith(
      expect.objectContaining({ operationId: 'op-unlocked', status: 'rejected' }),
    );

    await handlers.agent_run_request({
      agentType: 'codex',
      handTools: 'local-system',
      operationId: 'op-codex',
    });
    expect(client.sendAgentRunAck).toHaveBeenLastCalledWith(
      expect.objectContaining({ operationId: 'op-codex', status: 'rejected' }),
    );
  });

  it('allows brainExec runs across providers with relay credentials and rejects raw OAuth tokens', async () => {
    vi.mocked(spawnHeteroAgentRun).mockClear();

    // Defense-in-depth: raw claude-oauth-token must NEVER enter a brainExec subprocess with Bash.
    await handlers.agent_run_request({
      agentType: 'claude-code',
      brainExec: { handDeviceId: 'dev_hand', mode: 'local-system' },
      operationId: 'op-raw-oauth',
      runCredential: {
        provider: 'claude-code',
        secret: {
          expiresAt: '2027-01-01T00:00:00Z',
          token: 'sk-ant-oat-raw',
          type: 'claude-oauth-token',
        },
      },
    });
    expect(client.sendAgentRunAck).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operationId: 'op-raw-oauth',
        reason: expect.stringContaining('refuses raw OAuth credentials'),
        status: 'rejected',
      }),
    );
    expect(spawnHeteroAgentRun).not.toHaveBeenCalled();

    // Short-lived anthropic-relay credential is allowed for Claude Code brainExec.
    await handlers.agent_run_request({
      agentType: 'claude-code',
      brainExec: {
        handDeviceId: 'dev_hand',
        handWorkingDirectory: '/Users/dev/app',
        mode: 'local-system',
      },
      operationId: 'op-relay-ok',
      runCredential: {
        provider: 'claude-code',
        secret: {
          baseUrl: 'https://relay.lobe.test/claude',
          expiresAt: '2027-01-01T00:00:00Z',
          token: 'relay-jwt',
          type: 'anthropic-relay',
        },
      },
    });
    expect(client.sendAgentRunAck).toHaveBeenLastCalledWith(
      expect.objectContaining({ operationId: 'op-relay-ok', status: 'accepted' }),
    );

    // Local loopback proxy credential is allowed for Claude Code brainExec
    // (lh connect holds the real OAuth token in memory and only hands the CLI
    // an ephemeral loopback URL and per-run random token).
    await handlers.agent_run_request({
      agentType: 'claude-code',
      brainExec: {
        handDeviceId: 'dev_hand',
        handWorkingDirectory: '/Users/dev/app',
        mode: 'local-system',
      },
      operationId: 'op-local-proxy-ok',
      runCredential: {
        provider: 'claude-code',
        secret: {
          expiresAt: '2027-01-01T00:00:00Z',
          token: 'sk-ant-oat-local-proxy',
          type: 'claude-oauth-local-proxy',
        },
      },
    });
    expect(client.sendAgentRunAck).toHaveBeenLastCalledWith(
      expect.objectContaining({ operationId: 'op-local-proxy-ok', status: 'accepted' }),
    );

    // Other local providers (e.g. Codex) are also allowed under brainExec.
    await handlers.agent_run_request({
      agentType: 'codex',
      brainExec: { handDeviceId: 'dev_hand', mode: 'local-system' },
      operationId: 'op-codex-exec',
    });
    expect(client.sendAgentRunAck).toHaveBeenLastCalledWith(
      expect.objectContaining({ operationId: 'op-codex-exec', status: 'accepted' }),
    );
    expect(spawnHeteroAgentRun).toHaveBeenCalledTimes(3);
  });
});
