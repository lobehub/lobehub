// @vitest-environment node
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  accounts: vi.fn(),
  covered: vi.fn(),
  findByDeviceId: vi.fn(),
  getAccount: vi.fn(),
  listByDevice: vi.fn(),
  readDeviceSystemInfo: vi.fn(),
}));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(async () => ({})) }));
vi.mock('@/business/server/deviceAgentPlanCoverage', () => ({
  isDeviceAgentCoveredByPlan: mocks.covered,
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn(function () {
    return { findByDeviceId: mocks.findByDeviceId, findWorkspaceDeviceById: vi.fn() };
  }),
}));
vi.mock('@/database/models/agentQuota', () => ({
  AgentProviderAccountLoginModel: vi.fn(function () {
    return { listByDevice: mocks.listByDevice };
  }),
  AgentProviderAccountModel: vi.fn(function () {
    return { list: mocks.accounts };
  }),
}));
vi.mock('@/server/services/codexHostedLogin', () => ({
  CodexHostedLoginService: vi.fn(function () {
    return { getAccount: mocks.getAccount };
  }),
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { readDeviceSystemInfo: mocks.readDeviceSystemInfo },
}));

const { codexHostedLoginRouter } = await import('../codexHostedLogin');

const status = async () =>
  (
    await codexHostedLoginRouter
      .createCaller({ serverDB: {}, userId: 'user-1' } as never)
      .status({ agentId: 'agent-1', deviceId: 'dev-1' })
  ).device;

const account = { email: 'me@example.com', expired: false, id: 'acc-1', planTier: 'pro' };
const runtimes = (...supportedAgentRuntimes: string[]) =>
  mocks.readDeviceSystemInfo.mockResolvedValue({
    ok: true,
    systemInfo: { supportedAgentRuntimes },
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.accounts.mockResolvedValue([
    { id: 'codex-row', provider: 'codex' },
    { id: 'claude-row', provider: 'claude-code' },
  ]);
  mocks.covered.mockResolvedValue(false);
  mocks.findByDeviceId.mockResolvedValue({
    id: 'row-1',
    identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  });
  mocks.listByDevice.mockResolvedValue([]);
  runtimes('codex-hosted-login-v1');
});

describe('codexHostedLogin.status on a device', () => {
  it('offers to sign in only where it would help', async () => {
    expect(await status()).toBe('signed-out');

    // A Claude login on the machine is no Codex login.
    mocks.listByDevice.mockResolvedValue([{ accountId: 'claude-row' }]);
    expect(await status()).toBe('signed-out');

    mocks.listByDevice.mockResolvedValue([{ accountId: 'codex-row' }]);
    expect(await status()).toBe('device');
  });

  it('reports the hosted login, and asks again once it expired', async () => {
    mocks.getAccount.mockResolvedValue(account);
    expect(await status()).toBe('hosted');
    mocks.getAccount.mockResolvedValue({ ...account, expired: true });
    expect(await status()).toBe('signed-out');

    // A run would still take the hosted login first, unless the client cannot.
    mocks.listByDevice.mockResolvedValue([{ accountId: 'codex-row' }]);
    expect(await status()).toBe('signed-out');
    runtimes('codex-app-server-v1');
    expect(await status()).toBe('device');
  });

  it('asks for an update only when a login is there that the client cannot take', async () => {
    runtimes('codex-app-server-v1');
    expect(await status()).toBe('unknown');
    mocks.getAccount.mockResolvedValue(account);
    expect(await status()).toBe('update-required');
  });

  it('says nothing about a machine that does not answer', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({ ok: false, reason: 'TIMEOUT' });
    expect(await status()).toBe('unknown');
    mocks.getAccount.mockResolvedValue(account);
    expect(await status()).toBe('hosted');
  });

  it('needs no login where a plan pays, and none is offered on own computers', async () => {
    mocks.covered.mockResolvedValue(true);
    expect(await status()).toBe('plan');
    mocks.findByDeviceId.mockResolvedValue({ id: 'row-1', identitySource: 'machine-id' });
    expect(await status()).toBe('unknown');
    expect(mocks.readDeviceSystemInfo).not.toHaveBeenCalled();
  });
});
