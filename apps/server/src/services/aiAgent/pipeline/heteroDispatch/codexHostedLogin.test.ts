import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { issueCodexSandboxLogin, prepareCodexHostedLogin } from './codexHostedLogin';

const mocks = vi.hoisted(() => ({ getAccount: vi.fn(), issueRunSecret: vi.fn() }));

vi.mock('@/server/services/codexHostedLogin', () => {
  class CodexHostedLoginExpiredError extends Error {
    constructor() {
      super('expired');
    }
  }
  return {
    CodexHostedLoginExpiredError,
    CodexHostedLoginService: vi.fn(function () {
      return mocks;
    }),
  };
});

const { CodexHostedLoginExpiredError } = await import('@/server/services/codexHostedLogin');

const readSystemInfo = vi.fn();
const cloudDevice = { id: 'row-1', identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE };
const secret = { accountId: 'a', expiresAt: 'x', token: 't', type: 'chatgpt-auth-tokens' };

const prepare = (
  params: Partial<Parameters<typeof prepareCodexHostedLogin>[1]> = {},
  deps: object = {},
) =>
  prepareCodexHostedLogin({ db: {}, userId: 'user-1', ...deps } as never, {
    device: cloudDevice,
    heteroType: 'codex',
    heterogeneousProvider: { type: 'codex' } as never,
    readSystemInfo,
    resume: false,
    ...params,
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getAccount.mockResolvedValue({ id: 'acc-1' });
  mocks.issueRunSecret.mockResolvedValue(secret);
  readSystemInfo.mockResolvedValue({
    ok: true,
    systemInfo: { supportedAgentRuntimes: ['codex-app-server-v1', 'codex-hosted-login-v1'] },
  });
});

describe('prepareCodexHostedLogin', () => {
  it('issues the login for the connection that said it takes one', async () => {
    const login = await prepare();
    expect(login).toMatchObject({ accountId: 'acc-1', clientKinds: ['cli'] });
    // Nothing is fetched until the caller knows no plan pays for the run.
    expect(mocks.issueRunSecret).not.toHaveBeenCalled();
    expect(await login!.issue()).toEqual({ credential: { provider: 'codex', secret } });
  });

  const own = { id: 'row-2', identitySource: 'machine-id', userId: 'user-1' };

  it.each([undefined, 'ws-1'])('uses the enroller’s login in scope %s', async (workspaceId) => {
    const login = await prepare({
      device: { ...own, workspaceId: workspaceId ?? null },
      deviceWorkspaceId: workspaceId,
    });
    expect(mocks.issueRunSecret).not.toHaveBeenCalled();
    expect(await login!.issue()).toEqual({ credential: { provider: 'codex', secret } });
  });

  it.each([
    ['another agent', { heteroType: 'claude-code' }, {}],
    ['API auth', { heterogeneousProvider: { authMode: 'api', type: 'codex' } }, {}],
    ['an unknown enroller', { device: { id: 'row-2', identitySource: 'machine-id' } }, {}],
    ['a visitor on the owner’s device', { device: own }, { includeShareVisitor: true }],
    ['a different registration', { device: own, deviceWorkspaceId: 'ws-1' }, {}],
    [
      'another workspace member',
      { device: { ...own, userId: 'user-2', workspaceId: 'ws-1' }, deviceWorkspaceId: 'ws-1' },
      {},
    ],
    ['an unknown device', { device: undefined }, {}],
    ['a share visitor', {}, { includeShareVisitor: true }],
  ])('stays out of a run of %s', async (_name, params, deps) => {
    expect(await prepare(params as never, deps)).toBeUndefined();
    expect(mocks.getAccount).not.toHaveBeenCalled();
  });

  it('leaves the device login alone when nobody signed in or the client is too old', async () => {
    readSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: ['codex-app-server-v1'] },
    });
    expect(await prepare()).toBeUndefined();

    mocks.getAccount.mockResolvedValue(undefined);
    expect(await prepare()).toBeUndefined();
  });

  it('names custom arguments the login cannot run with', async () => {
    const login = await prepare({
      heterogeneousProvider: { args: ['--profile', 'work'], type: 'codex' } as never,
    });
    expect(await login!.issue()).toEqual({ error: expect.stringContaining('--profile') });
    expect(mocks.issueRunSecret).not.toHaveBeenCalled();
  });

  it('says so when the login has expired', async () => {
    mocks.issueRunSecret.mockRejectedValue(new CodexHostedLoginExpiredError());
    expect(await (await prepare())!.issue()).toEqual({ error: 'expired' });
  });
});

describe('issueCodexSandboxLogin', () => {
  const issue = (heterogeneousProvider: object = { type: 'codex' }) =>
    issueCodexSandboxLogin({ db: {}, userId: 'user-1' } as never, {
      heterogeneousProvider: heterogeneousProvider as never,
      resume: false,
    });

  it('hands out the login of whoever runs the agent', async () => {
    expect(await issue()).toEqual({ accountId: 'acc-1', secret });
  });

  it('refuses a run without a login, which the sandbox could not start', async () => {
    mocks.getAccount.mockResolvedValue(undefined);
    expect(await issue()).toEqual({ error: expect.stringContaining('Sign in to Codex') });
    expect(mocks.issueRunSecret).not.toHaveBeenCalled();
  });

  it('refuses an expired login and arguments the app server cannot honor', async () => {
    expect(await issue({ args: ['--profile', 'work'], type: 'codex' })).toHaveProperty('error');
    expect(mocks.issueRunSecret).not.toHaveBeenCalled();

    mocks.issueRunSecret.mockRejectedValue(new CodexHostedLoginExpiredError());
    expect(await issue()).toEqual({ error: 'expired' });
  });
});
