import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createLambdaClient, getCodexQuota, ingestSnapshot, syncDeviceLogins } = vi.hoisted(() => {
  const ingestSnapshot = vi.fn(async () => undefined);
  const syncDeviceLogins = vi.fn(async () => undefined);
  return {
    createLambdaClient: vi.fn(() => ({
      agentQuota: {
        ingestSnapshot: { mutate: ingestSnapshot },
        syncDeviceLogins: { mutate: syncDeviceLogins },
      },
    })),
    getCodexQuota: vi.fn(),
    ingestSnapshot,
    syncDeviceLogins,
  };
});

vi.mock('../api/client', () => ({ createLambdaClient }));
vi.mock('@lobechat/device-control', () => ({ getCodexQuota }));

const { createCodexLoginReporter } = await import('./codexLogins');

describe('createCodexLoginReporter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCodexQuota.mockResolvedValue({
      error: null,
      identity: { externalAccountId: 'acc-1' },
      provider: 'codex',
      readings: [],
      session: null,
      status: 'ok',
      updatedAt: 0,
      weekly: null,
    });
  });

  it('reports with the current token, in the connection or share workspace', async () => {
    let auth = { serverUrl: 'https://a.test', token: 't1', tokenType: 'jwt' as const };
    const reporter = createCodexLoginReporter({
      connectionWorkspaceId: 'ws-main',
      getAuth: () => auth,
      warn: vi.fn(),
    });

    await reporter.report({ deviceId: 'dev-1' });
    auth = { ...auth, token: 't2' };
    await reporter.report({ deviceId: 'dev-share', workspaceId: 'ws-share' });
    reporter.stop();

    expect(createLambdaClient).toHaveBeenCalledWith(
      expect.objectContaining({ token: 't1' }),
      'ws-main',
    );
    expect(createLambdaClient).toHaveBeenCalledWith(
      expect.objectContaining({ token: 't2' }),
      'ws-share',
    );
    expect(syncDeviceLogins).toHaveBeenCalledWith({
      deviceId: 'dev-share',
      externalAccountIds: ['acc-1'],
      provider: 'codex',
    });
    expect(ingestSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'dev-1', provider: 'codex' }),
    );
  });
});
