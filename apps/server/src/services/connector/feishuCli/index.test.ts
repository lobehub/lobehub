import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as UserAuthModule from './userAuth';

const model = vi.hoisted(() => {
  const model = {
    create: vi.fn(),
    createUnlessIdentifierHeld: vi.fn(),
    findById: vi.fn(),
    findScopedByIdentifier: vi.fn(),
    forRow: vi.fn(),
    resolveByIdentifiers: vi.fn(),
    update: vi.fn(),
    updateStatus: vi.fn(),
  };
  return model;
});
const ConnectorModel = vi.hoisted(() => vi.fn());
const refreshFeishuUserToken = vi.hoisted(() => vi.fn());
const getAgentToolPolicy = vi.hoisted(() => vi.fn());
const agentModelCtor = vi.hoisted(() => vi.fn());

vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn(function (...args: unknown[]) {
    agentModelCtor(...args);
    return { getAgentToolPolicy };
  }),
}));

vi.mock('@/database/models/connector', () => ({ ConnectorModel }));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: vi.fn().mockResolvedValue({}) },
}));
vi.mock('./userAuth', async (importOriginal) => ({
  ...(await importOriginal<typeof UserAuthModule>()),
  refreshFeishuUserToken,
}));

const { FeishuReauthorizationRequiredError } = await import('./userAuth');
const {
  createFeishuCliConnectorModel,
  findFeishuCliConnector,
  hasFeishuCliConnection,
  resolveFeishuCliAuth,
  saveFeishuCliApp,
} = await import('./index');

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
  ConnectorModel.mockImplementation(function () {
    return model;
  });
  model.forRow.mockReturnValue(model);
});

/** The run's resolved Feishu row, as `resolveByIdentifiers` returns it. */
const resolvesTo = (row: unknown) => model.resolveByIdentifiers.mockResolvedValue(row ? [row] : []);

describe('resolveFeishuCliAuth', () => {
  const resolve = () => resolveFeishuCliAuth({} as any, 'user');

  it('is undefined when Feishu is not connected', async () => {
    resolvesTo(null);
    expect(await resolve()).toBeUndefined();

    resolvesTo(connector({ status: 'disconnected' }));
    expect(await resolve()).toBeUndefined();

    resolvesTo(connector({ isEnabled: false }));
    expect(await resolve()).toBeUndefined();
  });

  it('resolves the row for the run, in its workspace', async () => {
    resolvesTo(connector());
    await resolveFeishuCliAuth({} as any, 'user', {
      agentId: 'agent',
      topicId: 'topic',
      workspaceId: 'ws',
    });

    expect(ConnectorModel).toHaveBeenCalledWith({}, 'user', 'ws', {});
    expect(model.resolveByIdentifiers).toHaveBeenCalledWith(['feishu'], {
      agentId: 'agent',
      topicId: 'topic',
    });
  });

  it('writes a refresh through the resolved row’s own scope', async () => {
    const personal = { ...model, update: vi.fn() };
    model.forRow.mockReturnValue(personal);
    resolvesTo(connector({}, { expiresAt: Date.now() + 60_000 }));
    refreshFeishuUserToken.mockResolvedValue({ accessToken: 'u-2', expiresAt: Date.now() + HOUR });

    await resolve();
    expect(personal.update).toHaveBeenCalled();
    expect(model.update).not.toHaveBeenCalled();
  });

  it('returns a valid token without refreshing', async () => {
    resolvesTo(connector());
    expect(await resolve()).toEqual({ accessToken: 'u-1', appId: 'cli_app', brand: 'feishu' });
    expect(refreshFeishuUserToken).not.toHaveBeenCalled();
  });

  it('refreshes a token about to expire and stores the rotated one', async () => {
    resolvesTo(connector({}, { expiresAt: Date.now() + 60_000 }));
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
    resolvesTo(connector({}, { expiresAt: Date.now() + 60_000 }));
    refreshFeishuUserToken.mockResolvedValue({ accessToken: 'u-2', expiresAt: Date.now() + HOUR });

    await Promise.all([resolve(), resolve(), resolve()]);
    expect(refreshFeishuUserToken).toHaveBeenCalledTimes(1);
  });

  it('marks the connector for reconnection when Feishu refuses the grant', async () => {
    resolvesTo(connector({}, { expiresAt: Date.now() + 60_000 }));
    model.findById.mockResolvedValue(connector({}, { expiresAt: Date.now() + 60_000 }));
    refreshFeishuUserToken.mockRejectedValue(new FeishuReauthorizationRequiredError());

    expect(await resolve()).toBeNull();
    expect(model.updateStatus).toHaveBeenCalledWith('conn', 'error');
  });

  it('uses a token another process rotated meanwhile', async () => {
    resolvesTo(connector({}, { expiresAt: Date.now() + 60_000 }));
    model.findById.mockResolvedValue(connector({}, { accessToken: 'u-other' }));
    refreshFeishuUserToken.mockRejectedValue(new FeishuReauthorizationRequiredError());

    expect(await resolve()).toMatchObject({ accessToken: 'u-other' });
    expect(model.updateStatus).not.toHaveBeenCalled();
  });

  it('does not retry a connection Feishu already refused', async () => {
    resolvesTo(connector({ status: 'error' }));
    expect(await resolve()).toBeNull();
    expect(refreshFeishuUserToken).not.toHaveBeenCalled();
  });
});

describe("resolveFeishuCliAuth — the run agent's Feishu switch", () => {
  const resolve = () =>
    resolveFeishuCliAuth({} as any, 'user', { agentId: 'agt-1', workspaceId: 'ws-1' });

  beforeEach(() => {
    resolvesTo(connector());
  });

  it('withholds the credentials when the agent turned Feishu off', async () => {
    getAgentToolPolicy.mockResolvedValue({
      chatConfig: {},
      plugins: [{ identifier: 'feishu', mode: 'disabled' }],
    });

    expect(await resolve()).toBeUndefined();
    expect(model.resolveByIdentifiers).not.toHaveBeenCalled();
    expect(agentModelCtor).toHaveBeenCalledWith({}, 'user', 'ws-1');
    expect(getAgentToolPolicy).toHaveBeenCalledWith('agt-1');
  });

  it('hands them over when Feishu is on by default in agent mode', async () => {
    getAgentToolPolicy.mockResolvedValue({ chatConfig: {}, plugins: [] });

    expect(await resolve()).toEqual({ accessToken: 'u-1', appId: 'cli_app', brand: 'feishu' });
  });

  it('hands nothing over, without asking to reauthorize, when the switch cannot be read', async () => {
    getAgentToolPolicy.mockRejectedValue(new Error('db down'));

    expect(await resolve()).toBeUndefined();
    expect(model.resolveByIdentifiers).not.toHaveBeenCalled();
  });

  it('keeps the account connection for a run without a readable agent', async () => {
    getAgentToolPolicy.mockResolvedValue(undefined);
    expect(await resolve()).toEqual({ accessToken: 'u-1', appId: 'cli_app', brand: 'feishu' });

    expect(await resolveFeishuCliAuth({} as any, 'user')).toEqual({
      accessToken: 'u-1',
      appId: 'cli_app',
      brand: 'feishu',
    });
  });
});

describe('saveFeishuCliApp', () => {
  const save = async (app: Parameters<typeof saveFeishuCliApp>[2]) =>
    saveFeishuCliApp(await createFeishuCliConnectorModel({} as any, 'user', 'ws'), 'user', app);

  it('creates a shared, disconnected connector holding only the app secret', async () => {
    model.findScopedByIdentifier.mockResolvedValue(null);
    model.createUnlessIdentifierHeld.mockResolvedValue({ created: { id: 'new' } });

    const id = await save({
      appId: 'cli_app',
      appSecret: 'secret',
      brand: 'lark',
      openId: 'ou_1',
    });

    expect(id).toBe('new');
    expect(ConnectorModel).toHaveBeenCalledWith({}, 'user', 'ws', {});
    expect(model.create).not.toHaveBeenCalled();
    const params = model.createUnlessIdentifierHeld.mock.calls[0][0];
    expect(params).toMatchObject({
      identifier: 'feishu',
      visibility: 'public',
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

  it('keeps a shared Feishu another member connected and makes this one private', async () => {
    model.findScopedByIdentifier.mockResolvedValue(null);
    model.createUnlessIdentifierHeld.mockResolvedValue({ holder: { id: 'theirs' } });
    model.create.mockResolvedValue({ id: 'mine' });

    const id = await save({ appId: 'cli_app', appSecret: 'secret', brand: 'feishu' });

    expect(id).toBe('mine');
    expect(model.create.mock.calls[0][0]).toMatchObject({
      identifier: 'feishu',
      visibility: 'private',
    });
  });

  it('replaces the app on reconnect and drops the old tokens', async () => {
    model.findScopedByIdentifier.mockResolvedValue(connector({ userId: 'user' }));

    await save({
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

describe('findFeishuCliConnector', () => {
  const find = async () =>
    findFeishuCliConnector(await createFeishuCliConnectorModel({} as any, 'user', 'ws'), 'user');

  it('prefers the caller’s private row', async () => {
    model.findScopedByIdentifier.mockResolvedValueOnce(connector({ id: 'private' }));
    expect(await find()).toMatchObject({ id: 'private' });
    expect(model.findScopedByIdentifier).toHaveBeenCalledWith(
      'feishu',
      undefined,
      undefined,
      'private',
    );
  });

  it('is the shared row only when the caller created it', async () => {
    model.findScopedByIdentifier
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(connector({ id: 'shared', userId: 'user' }));
    expect(await find()).toMatchObject({ id: 'shared' });

    model.findScopedByIdentifier
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(connector({ id: 'shared', userId: 'teammate' }));
    expect(await find()).toBeNull();
  });
});

describe('findFeishuCliConnector without a user', () => {
  it('returns the shared row whoever created it', async () => {
    model.findScopedByIdentifier
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(connector({ id: 'shared', userId: 'teammate' }));
    expect(
      await findFeishuCliConnector(await createFeishuCliConnectorModel({} as any, 'user')),
    ).toMatchObject({ id: 'shared' });
  });
});

describe('hasFeishuCliConnection', () => {
  it('reads the row the run resolves, in its workspace', async () => {
    resolvesTo(connector());
    expect(
      await hasFeishuCliConnection({} as any, 'user', { agentId: 'agent', workspaceId: 'ws' }),
    ).toBe(true);
    expect(ConnectorModel).toHaveBeenCalledWith({}, 'user', 'ws');
    expect(model.resolveByIdentifiers).toHaveBeenCalledWith(['feishu'], {
      agentId: 'agent',
      topicId: undefined,
    });
  });

  it('is false when the run has no usable Feishu', async () => {
    resolvesTo(null);
    expect(await hasFeishuCliConnection({} as any, 'user')).toBe(false);
    resolvesTo(connector({ status: 'error' }));
    expect(await hasFeishuCliConnection({} as any, 'user')).toBe(false);
    resolvesTo(connector({ metadata: {} }));
    expect(await hasFeishuCliConnection({} as any, 'user')).toBe(false);
  });
});
