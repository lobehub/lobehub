// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConnectorModel } from '@/database/models/connector';

import { connectorRouter } from '../connector';

vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/connector', () => ({ ConnectorModel: vi.fn() }));
vi.mock('@/database/models/connectorTool', () => ({ ConnectorToolModel: vi.fn() }));
vi.mock('@/database/models/plugin', () => ({ PluginModel: vi.fn() }));
const findPersonalByDeviceId = vi.hoisted(() => vi.fn());
vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn(function DeviceModel() {
    return { findPersonalByDeviceId, findWorkspaceDeviceById: vi.fn() };
  }),
}));
const lifecycle = vi.hoisted(() => ({
  // A connector server that never answers: nothing on the save path may wait for it.
  refresh: vi.fn(() => new Promise<void>(() => {})),
  schedule: vi.fn(),
}));
vi.mock('@/server/services/inboundWebhook/lifecycle', () => ({
  refreshByConnector: lifecycle.refresh,
  removeByConnector: vi.fn(),
  scheduleRefreshByConnector: lifecycle.schedule,
}));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => ({}) },
}));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return {
    requireWorkspaceRoleWhenScoped: () => mod.trpc.middleware((opts: any) => opts.next()),
    wsCompatProcedure: mod.trpc.procedure,
  };
});
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) =>
    opts.next({ ctx: { ...opts.ctx, serverDB: opts.ctx.serverDB ?? {} } }),
}));

const CONNECTOR_ID = '9f1f6f30-0000-4000-8000-000000000003';

describe('connectorRouter.update', () => {
  let connectorModelMock: { findById: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
  const update = (patch: Record<string, unknown>) =>
    connectorRouter
      .createCaller({ serverDB: {}, userId: 'me' } as any)
      .update({ id: CONNECTOR_ID, patch });

  beforeEach(() => {
    vi.clearAllMocks();
    connectorModelMock = {
      findById: vi.fn().mockResolvedValue({ id: CONNECTOR_ID, metadata: {}, userId: 'me' }),
      update: vi.fn(),
    };
    vi.mocked(ConnectorModel).mockImplementation(function () {
      return connectorModelMock as any;
    });
  });

  // A client undoes a failed OAuth edit only when it can tell a callback that
  // connected the row from a canceled popup: only that callback reconnects it
  it('leaves the row disconnected until a new OAuth client is authorized', async () => {
    await update({ mcpServerUrl: 'https://new.example.com', oidcConfig: { scheme: 'dcr' } });

    expect(connectorModelMock.update).toHaveBeenCalledWith(
      CONNECTOR_ID,
      expect.objectContaining({ oidcConfig: { scheme: 'dcr' }, status: 'disconnected' }),
    );
  });

  it('drops an OAuth client without touching the status', async () => {
    await update({ oidcConfig: null });

    const [, stored] = connectorModelMock.update.mock.calls[0];
    expect(stored).toMatchObject({ oidcConfig: null });
    expect(stored).not.toHaveProperty('status');
  });

  // Undoing a failed custom install over a legacy marketplace projection: the
  // install's `create` made the row `custom`, the rollback makes it marketplace
  it('puts a row back on the install source it came from', async () => {
    await update({ mcpConnectionType: null, mcpServerUrl: null, sourceType: 'marketplace' });

    expect(connectorModelMock.update).toHaveBeenCalledWith(
      CONNECTOR_ID,
      expect.objectContaining({ mcpServerUrl: null, sourceType: 'marketplace' }),
    );
  });

  it('refuses to turn a row into a builtin tool', async () => {
    await expect(update({ sourceType: 'builtin' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(connectorModelMock.update).not.toHaveBeenCalled();
  });

  describe('a pre-registered OAuth client', () => {
    const stored = {
      authorizationEndpoint: 'https://login.provider.example/authorize',
      clientId: 'mine',
      clientSecret: 'old-secret',
      issuer: 'https://login.provider.example',
      scheme: 'pre_registration',
      tokenEndpoint: 'https://login.provider.example/token',
    };

    beforeEach(() => {
      connectorModelMock.findById.mockResolvedValue({
        id: CONNECTOR_ID,
        mcpServerUrl: 'https://mcp.example.com/mcp',
        metadata: {},
        oidcConfig: stored,
        userId: 'me',
      });
    });

    it('keeps the saved authorization server when only the secret is rotated', async () => {
      await update({
        oidcConfig: { clientId: 'mine', clientSecret: 'new-secret', scheme: 'pre_registration' },
      });

      expect(connectorModelMock.update.mock.calls[0][1].oidcConfig).toEqual({
        ...stored,
        clientSecret: 'new-secret',
      });
    });

    it.each([
      ['resent by the form', { oidcConfig: { clientId: 'mine', scheme: 'pre_registration' } }],
      ['not resent', {}],
    ])(
      'discovers the authorization server again for a new server URL (client %s)',
      async (_, rest) => {
        await update({ mcpServerUrl: 'https://mcp.other.example/mcp', ...rest });

        const { oidcConfig } = connectorModelMock.update.mock.calls[0][1];
        expect(oidcConfig).toMatchObject({
          clientId: 'mine',
          clientSecret: 'old-secret',
          scheme: 'pre_registration',
        });
        expect(oidcConfig.issuer).toBeUndefined();
        expect(oidcConfig.tokenEndpoint).toBeUndefined();
        expect(oidcConfig.authorizationEndpoint).toBeUndefined();
      },
    );

    it('keeps an authorization server given with the new server URL', async () => {
      await update({
        mcpServerUrl: 'https://mcp.other.example/mcp',
        oidcConfig: {
          clientId: 'mine',
          issuer: 'https://login.provider.example',
          scheme: 'pre_registration',
        },
      });

      expect(connectorModelMock.update.mock.calls[0][1].oidcConfig.issuer).toBe(
        'https://login.provider.example',
      );
    });
  });

  it('keeps the status of an edit that brings no OAuth client', async () => {
    await update({ name: 'Renamed' });

    expect(connectorModelMock.update.mock.calls[0][1]).not.toHaveProperty('status');
  });

  it("binds one of the caller's own devices, and refuses any other", async () => {
    findPersonalByDeviceId.mockImplementation(async (id: string) =>
      id === 'my-laptop' ? { deviceId: id } : undefined,
    );

    await update({ metadata: { boundDeviceId: 'my-laptop' } });
    expect(connectorModelMock.update).toHaveBeenCalledWith(
      CONNECTOR_ID,
      expect.objectContaining({ metadata: { boundDeviceId: 'my-laptop' } }),
    );

    connectorModelMock.update.mockClear();
    await expect(update({ metadata: { boundDeviceId: 'not-mine' } })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(connectorModelMock.update).not.toHaveBeenCalled();
  });

  it('saves new credentials without waiting to renew the event subscriptions', async () => {
    await update({ credentials: { token: 'new-token', type: 'bearer' } });

    expect(connectorModelMock.update).toHaveBeenCalled();
    expect(lifecycle.schedule).toHaveBeenCalledWith(
      {},
      { userId: 'me', workspaceId: undefined },
      CONNECTOR_ID,
    );
    expect(lifecycle.refresh).not.toHaveBeenCalled();
  });
});
