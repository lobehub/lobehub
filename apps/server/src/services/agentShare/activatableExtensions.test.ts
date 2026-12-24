import { beforeEach, describe, expect, it, vi } from 'vitest';

import { listShareActivatableExtensionIds } from './activatableExtensions';

const mocks = vi.hoisted(() => ({
  queryAvailableForAgent: vi.fn(),
  queryPlugins: vi.fn(),
}));

// Constructor mocks must be `function`s: `new` on an arrow-function mock throws.
vi.mock('@/database/models/connector', () => ({
  ConnectorModel: vi.fn(function () {
    return { queryAvailableForAgent: mocks.queryAvailableForAgent };
  }),
}));
vi.mock('@/database/models/plugin', () => ({
  PluginModel: vi.fn(function () {
    return { query: mocks.queryPlugins };
  }),
}));

describe('listShareActivatableExtensionIds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queryAvailableForAgent.mockResolvedValue([
      { id: '1', identifier: 'mcp-connected', isEnabled: true, status: 'connected' },
      { id: '2', identifier: 'mcp-disconnected', isEnabled: true, status: 'error' },
      { id: '3', identifier: 'mcp-switched-off', isEnabled: false, status: 'connected' },
    ]);
    mocks.queryPlugins.mockResolvedValue([
      { identifier: 'plugin-installed' },
      { identifier: 'builtin-calculator' },
    ]);
  });

  it("lists the Agent's connected connectors, installed plugins and LobeHub connections", async () => {
    const ids = await listShareActivatableExtensionIds({
      agentId: 'agent-1',
      db: {} as any,
      listLobehubSkillProviderIds: async () => ['linear'],
      userId: 'owner',
    });

    expect(ids).toEqual(['mcp-connected', 'plugin-installed', 'linear']);
    expect(mocks.queryAvailableForAgent).toHaveBeenCalledWith('agent-1');
  });

  it('leaves user-defined MCPs to what the Agent turned on', async () => {
    mocks.queryAvailableForAgent.mockResolvedValue([
      {
        id: '1',
        identifier: 'gmail',
        isEnabled: true,
        sourceType: 'marketplace',
        status: 'connected',
      },
      { id: '2', identifier: 'my-mcp', isEnabled: true, sourceType: 'custom', status: 'connected' },
      {
        agentId: 'agent-1',
        id: '3',
        identifier: 'agent-own-mcp',
        isEnabled: true,
        sourceType: 'custom',
        status: 'connected',
      },
    ]);
    mocks.queryPlugins.mockResolvedValue([
      { identifier: 'plugin-installed', type: 'plugin' },
      { identifier: 'legacy-custom', type: 'customPlugin' },
    ]);

    const ids = await listShareActivatableExtensionIds({
      agentId: 'agent-1',
      db: {} as any,
      userId: 'owner',
    });

    expect(ids).toEqual(['gmail', 'agent-own-mcp', 'plugin-installed']);
  });

  it('keeps pre-cutoff user-defined MCPs and legacy custom plugins on a pre-cutoff Agent', async () => {
    mocks.queryAvailableForAgent.mockResolvedValue([
      {
        createdAt: '2026-11-20T00:00:00Z',
        id: '1',
        identifier: 'legacy-mcp',
        isEnabled: true,
        sourceType: 'custom',
        status: 'connected',
      },
      {
        createdAt: '2026-12-07T00:00:00Z',
        id: '2',
        identifier: 'new-mcp',
        isEnabled: true,
        sourceType: 'custom',
        status: 'connected',
      },
    ]);
    mocks.queryPlugins.mockResolvedValue([{ identifier: 'legacy-custom', type: 'customPlugin' }]);

    await expect(
      listShareActivatableExtensionIds({
        agentCreatedAt: '2026-11-25T00:00:00Z',
        agentId: 'agent-1',
        db: {} as any,
        userId: 'owner',
      }),
    ).resolves.toEqual(['legacy-mcp', 'legacy-custom']);

    await expect(
      listShareActivatableExtensionIds({
        agentCreatedAt: '2026-12-07T00:00:00Z',
        agentId: 'agent-1',
        db: {} as any,
        userId: 'owner',
      }),
    ).resolves.toEqual([]);
  });

  it('keeps the database extensions when the Market lookup fails', async () => {
    const ids = await listShareActivatableExtensionIds({
      agentId: 'agent-1',
      db: {} as any,
      listLobehubSkillProviderIds: async () => {
        throw new Error('market down');
      },
      userId: 'owner',
    });

    expect(ids).toEqual(['mcp-connected', 'plugin-installed']);
  });
});
