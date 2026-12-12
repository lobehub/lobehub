import { beforeEach, describe, expect, it, vi } from 'vitest';

const ingest = vi.fn(async () => undefined);
const sync = vi.fn(async () => undefined);
const createLambdaClient = vi.fn((..._args: unknown[]) => ({
  agentQuota: { ingestSnapshot: { mutate: ingest }, syncDeviceLogins: { mutate: sync } },
}));
const listDefaultClaudeLogin = vi.fn();
const getClaudeCodeQuota = vi.fn();

vi.mock('../api/client', () => ({ createLambdaClient }));
vi.mock('@lobechat/device-control/claude-code-account-routing', () => ({ listDefaultClaudeLogin }));
vi.mock('@lobechat/device-control/claude-code-quota', () => ({ getClaudeCodeQuota }));

const { createClaudeLoginReporter } = await import('./claudeLogins');

const auth = { serverUrl: 'https://a.test', token: 't1', tokenType: 'jwt' as const };

describe('createClaudeLoginReporter', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reports the default login with its readings, then syncs the device logins', async () => {
    listDefaultClaudeLogin.mockResolvedValue([
      { configDir: null, identity: { externalAccountId: 'cl-1' } },
    ]);
    getClaudeCodeQuota.mockResolvedValue({
      identity: { externalAccountId: 'cl-1' },
      provider: 'claude-code',
      readings: [{ capturedAt: 1, limitType: 'session', utilization: 10 }],
      status: 'ok',
    });
    const reporter = createClaudeLoginReporter({
      connectionWorkspaceId: 'ws-1',
      getAuth: () => auth,
      warn: vi.fn(),
    });

    await reporter.report({ deviceId: 'dev-1' });
    reporter.stop();

    expect(createLambdaClient).toHaveBeenCalledWith(auth, 'ws-1');
    expect(ingest).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'dev-1', provider: 'claude-code' }),
    );
    expect(sync).toHaveBeenCalledWith({
      deviceId: 'dev-1',
      externalAccountIds: ['cl-1'],
      provider: 'claude-code',
    });
  });
});
