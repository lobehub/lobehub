import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createGatewayConnectedHandler } from '../gatewayConnectedHandler';

const fetchMock = vi.fn();
const gateway = { getStatus: () => 'connected' as const, matchesDeviceId: async () => true };

const codexSnapshot = {
  error: null,
  identity: { externalAccountId: 'acc-1' },
  provider: 'codex' as const,
  readings: [],
  session: null,
  status: 'ok' as const,
  updatedAt: 0,
  weekly: null,
};

const agentCtr = ({
  accounts = [],
  codex = codexSnapshot,
}: { accounts?: unknown[]; codex?: typeof codexSnapshot | Record<string, unknown> } = {}) =>
  ({
    getClaudeCodeQuota: vi.fn(async () => ({ identity: undefined, readings: [], status: 'error' })),
    getCodexQuota: vi.fn(async () => codex),
    listClaudeCodeAccounts: vi.fn(async () => accounts),
  }) as never;

const calls = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    body: JSON.parse(init.body).json,
    url,
    workspace: init.headers['X-Workspace-Id'],
  }));

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createGatewayConnectedHandler', () => {
  it('drains cleanups and reports the Codex login in the connection’s workspace', async () => {
    const handler = createGatewayConnectedHandler({
      getServerAuth: async () => ({ serverUrl: 'https://s.test', token: 't' }),
      gateway,
      logger: { warn: vi.fn() },
      heterogeneousAgentCtr: agentCtr(),
    });

    await handler({ deviceId: 'dev-ws', workspaceId: 'ws-1' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));

    expect(calls()).toEqual(
      expect.arrayContaining([
        {
          body: { deviceId: 'dev-ws' },
          url: 'https://s.test/trpc/lambda/device.drainWorktreeCleanups',
          workspace: 'ws-1',
        },
        {
          body: {
            deviceId: 'dev-ws',
            identity: { externalAccountId: 'acc-1' },
            provider: 'codex',
            readings: [],
          },
          url: 'https://s.test/trpc/lambda/agentQuota.ingestSnapshot',
          workspace: 'ws-1',
        },
        {
          body: { deviceId: 'dev-ws', externalAccountIds: ['acc-1'], provider: 'codex' },
          url: 'https://s.test/trpc/lambda/agentQuota.syncDeviceLogins',
          workspace: 'ws-1',
        },
      ]),
    );
  });

  it('registers the secret identity under a workspace share’s own device id, not the personal one', async () => {
    const registerWorkspaceSecretIdentity = vi.fn(async () => {});
    const handler = createGatewayConnectedHandler({
      getServerAuth: async () => ({ serverUrl: 'https://s.test', token: 't' }),
      gateway,
      logger: { warn: vi.fn() },
      heterogeneousAgentCtr: agentCtr(),
      registerWorkspaceSecretIdentity,
    });

    await handler({ deviceId: 'dev-personal' });
    expect(registerWorkspaceSecretIdentity).not.toHaveBeenCalled();

    await handler({ deviceId: 'dev-ws', workspaceId: 'ws-1' });
    expect(registerWorkspaceSecretIdentity).toHaveBeenCalledWith(
      { serverUrl: 'https://s.test', token: 't' },
      { deviceId: 'dev-ws', workspaceId: 'ws-1' },
    );
  });

  it('stops reporting to a workspace share once it is unenrolled', async () => {
    vi.useFakeTimers();
    let enrolled = true;
    const handler = createGatewayConnectedHandler({
      gateway: { getStatus: () => 'connected', matchesDeviceId: async () => enrolled },
      getServerAuth: async () => ({ serverUrl: 'https://s.test', token: 't' }),
      logger: { warn: vi.fn() },
      heterogeneousAgentCtr: agentCtr(),
    });

    await handler({ deviceId: 'dev-ws', workspaceId: 'ws-1' });
    await vi.advanceTimersByTimeAsync(0);
    fetchMock.mockClear();

    enrolled = false;
    await vi.advanceTimersByTimeAsync(2 * 15 * 60_000);
    vi.useRealTimers();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops the runs a quit or crash left unsettled on every connection', async () => {
    const sweepOrphanRuns = vi.fn().mockRejectedValue(new Error('offline'));
    const logger = { warn: vi.fn() };
    const handler = createGatewayConnectedHandler({
      getServerAuth: async () => ({ serverUrl: 'https://s.test', token: 't' }),
      gateway,
      logger,
      heterogeneousAgentCtr: agentCtr(),
      sweepOrphanRuns,
    });

    await handler({ deviceId: 'dev-1' });
    await handler({ deviceId: 'dev-ws', workspaceId: 'ws-1' });

    expect(sweepOrphanRuns).toHaveBeenCalledTimes(2);
    await vi.waitFor(() =>
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('offline')),
    );
  });

  it('calls nothing while the desktop is signed out', async () => {
    const handler = createGatewayConnectedHandler({
      getServerAuth: async () => null,
      gateway,
      logger: { warn: vi.fn() },
      heterogeneousAgentCtr: agentCtr(),
    });

    await handler({ deviceId: 'dev-1' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports every Claude login with the connection’s device id', async () => {
    const handler = createGatewayConnectedHandler({
      getServerAuth: async () => ({ serverUrl: 'https://s.test', token: 't' }),
      gateway,
      logger: { warn: vi.fn() },
      heterogeneousAgentCtr: agentCtr({
        accounts: [
          { configDir: null, identity: { externalAccountId: 'cl-1' } },
          { configDir: '/p/2', identity: { externalAccountId: 'cl-2' } },
        ],
        codex: { ...codexSnapshot, identity: null },
      }),
    });

    await handler({ deviceId: 'dev-1' });
    await vi.waitFor(() =>
      expect(calls().filter((c) => c.body.provider === 'claude-code')).toHaveLength(3),
    );

    expect(calls()).toEqual(
      expect.arrayContaining([
        {
          body: {
            deviceId: 'dev-1',
            externalAccountIds: ['cl-1', 'cl-2'],
            provider: 'claude-code',
          },
          url: 'https://s.test/trpc/lambda/agentQuota.syncDeviceLogins',
          workspace: undefined,
        },
      ]),
    );
  });
});
