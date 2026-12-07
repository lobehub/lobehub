import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as UserAuthModule from './userAuth';

const model = vi.hoisted(() => ({
  create: vi.fn(),
  findById: vi.fn(),
  findScopedByIdentifier: vi.fn(),
  update: vi.fn(),
  updateStatus: vi.fn(),
}));
const refreshFeishuUserToken = vi.hoisted(() => vi.fn());

vi.mock('@/database/models/connector', () => ({
  ConnectorModel: vi.fn(function () {
    return model;
  }),
}));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: vi.fn().mockResolvedValue({}) },
}));
vi.mock('./userAuth', async (importOriginal) => ({
  ...(await importOriginal<typeof UserAuthModule>()),
  refreshFeishuUserToken,
}));

const { FeishuReauthorizationRequiredError } = await import('./userAuth');
const { createFeishuCliConnectorModel, resolveFeishuCliAuth, saveFeishuCliApp } =
  await import('./index');

const HOUR = 60 * 60 * 1000;

const connector = (overrides: Record<string, unknown> = {}, credentials: object = {}) => ({
  credentials: {
    accessToken: 'u-1',
    clientSecret: 'secret',
    expiresAt: Date.now() + HOUR,
    refreshToken: 'r-1',
    type: 'oauth2',
    ...credentials,
  },
  id: 'conn',
  isEnabled: true,
  metadata: { feishuCli: { appId: 'cli_app', brand: 'feishu' } },
  status: 'connected',
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('resolveFeishuCliAuth', () => {
  const resolve = () => resolveFeishuCliAuth({} as any, 'user');

  it('is undefined when Feishu is not connected', async () => {
    model.findScopedByIdentifier.mockResolvedValue(null);
    expect(await resolve()).toBeUndefined();

    model.findScopedByIdentifier.mockResolvedValue(connector({ status: 'disconnected' }));
    expect(await resolve()).toBeUndefined();

    model.findScopedByIdentifier.mockResolvedValue(connector({ isEnabled: false }));
    expect(await resolve()).toBeUndefined();
  });

  it('returns a valid token without refreshing', async () => {
    model.findScopedByIdentifier.mockResolvedValue(connector());
    expect(await resolve()).toEqual({ accessToken: 'u-1', appId: 'cli_app', brand: 'feishu' });
    expect(refreshFeishuUserToken).not.toHaveBeenCalled();
  });

  it('refreshes a token about to expire and stores the rotated one', async () => {
    model.findScopedByIdentifier.mockResolvedValue(
      connector({}, { expiresAt: Date.now() + 60_000 }),
    );
    refreshFeishuUserToken.mockResolvedValue({
      accessToken: 'u-2',
      expiresAt: Date.now() + 2 * HOUR,
      refreshToken: 'r-2',
    });

    expect(await resolve()).toEqual({ accessToken: 'u-2', appId: 'cli_app', brand: 'feishu' });
    expect(refreshFeishuUserToken).toHaveBeenCalledWith(
      { appId: 'cli_app', appSecret: 'secret', brand: 'feishu' },
      'r-1',
    );
    const stored = JSON.parse(model.update.mock.calls[0][1].credentials);
    expect(stored).toMatchObject({
      accessToken: 'u-2',
      clientSecret: 'secret',
      refreshToken: 'r-2',
    });
  });

  it('refreshes once for concurrent callers', async () => {
    model.findScopedByIdentifier.mockResolvedValue(
      connector({}, { expiresAt: Date.now() + 60_000 }),
    );
    refreshFeishuUserToken.mockResolvedValue({ accessToken: 'u-2', expiresAt: Date.now() + HOUR });

    await Promise.all([resolve(), resolve(), resolve()]);
    expect(refreshFeishuUserToken).toHaveBeenCalledTimes(1);
  });

  it('marks the connector for reconnection when Feishu refuses the grant', async () => {
    model.findScopedByIdentifier.mockResolvedValue(
      connector({}, { expiresAt: Date.now() + 60_000 }),
    );
    model.findById.mockResolvedValue(connector({}, { expiresAt: Date.now() + 60_000 }));
    refreshFeishuUserToken.mockRejectedValue(new FeishuReauthorizationRequiredError());

    expect(await resolve()).toBeNull();
    expect(model.updateStatus).toHaveBeenCalledWith('conn', 'error');
  });

  it('uses a token another process rotated meanwhile', async () => {
    model.findScopedByIdentifier.mockResolvedValue(
      connector({}, { expiresAt: Date.now() + 60_000 }),
    );
    model.findById.mockResolvedValue(connector({}, { accessToken: 'u-other' }));
    refreshFeishuUserToken.mockRejectedValue(new FeishuReauthorizationRequiredError());

    expect(await resolve()).toMatchObject({ accessToken: 'u-other' });
    expect(model.updateStatus).not.toHaveBeenCalled();
  });

  it('does not retry a connection Feishu already refused', async () => {
    model.findScopedByIdentifier.mockResolvedValue(connector({ status: 'error' }));
    expect(await resolve()).toBeNull();
    expect(refreshFeishuUserToken).not.toHaveBeenCalled();
  });
});

describe('saveFeishuCliApp', () => {
  it('creates a personal, disconnected connector holding only the app secret', async () => {
    model.findScopedByIdentifier.mockResolvedValue(null);
    model.create.mockResolvedValue({ id: 'new' });

    const id = await saveFeishuCliApp(await createFeishuCliConnectorModel({} as any, 'user'), {
      appId: 'cli_app',
      appSecret: 'secret',
      brand: 'lark',
      openId: 'ou_1',
    });

    expect(id).toBe('new');
    const params = model.create.mock.calls[0][0];
    expect(params).toMatchObject({
      identifier: 'feishu',
      metadata: { feishuCli: { appId: 'cli_app', brand: 'lark', openId: 'ou_1' } },
      name: 'Lark',
      status: 'disconnected',
    });
    expect(JSON.parse(params.credentials)).toEqual({
      accessToken: '',
      clientSecret: 'secret',
      type: 'oauth2',
    });
  });

  it('replaces the app on reconnect and drops the old tokens', async () => {
    model.findScopedByIdentifier.mockResolvedValue(connector());

    await saveFeishuCliApp(await createFeishuCliConnectorModel({} as any, 'user'), {
      appId: 'cli_new',
      appSecret: 'secret-2',
      brand: 'feishu',
    });

    const patch = model.update.mock.calls[0][1];
    expect(patch.status).toBe('disconnected');
    // A leftover custom MCP row from the old Feishu entry becomes a CLI connector.
    expect(patch).toMatchObject({
      mcpServerUrl: null,
      oidcConfig: null,
      sourceType: 'builtin',
    });
    expect(JSON.parse(patch.credentials)).toEqual({
      accessToken: '',
      clientSecret: 'secret-2',
      type: 'oauth2',
    });
  });
});
