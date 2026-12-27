import type { Context } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const transfer = vi.hoisted(() => vi.fn());

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn().mockResolvedValue({}) }));
vi.mock('../services/agent-advanced.service', () => ({
  AgentAdvancedService: class {
    transfer = transfer;
  },
}));

const { AgentAdvancedController } = await import('./agent-advanced.controller');

/**
 * Credentials bound to one workspace (API keys and client_credentials tokens)
 * may not move an agent out of it; the service refuses when told `viaApiKey`.
 */
describe('AgentAdvancedController.transfer', () => {
  const contextFor = (authType: string | null) => {
    const values: Record<string, unknown> = { authType, userId: 'user-1', workspaceId: 'ws-1' };
    return {
      get: (key: string) => values[key],
      json: (body: unknown, status?: number) =>
        new Response(JSON.stringify(body), { status: status ?? 200 }),
      req: {
        valid: (target: string) =>
          target === 'json' ? { targetWorkspaceId: 'ws-2' } : { id: 'agt_1' },
      },
    } as unknown as Context;
  };

  beforeEach(() => {
    transfer.mockReset();
    transfer.mockResolvedValue({ id: 'agt_1', status: 'completed' });
  });

  it.each([
    ['apikey', true],
    ['oauth_client', true],
    ['oidc', false],
    [null, false],
  ])('passes viaApiKey for a %s credential: %s', async (authType, viaApiKey) => {
    await new AgentAdvancedController().transfer(contextFor(authType));

    expect(transfer).toHaveBeenCalledWith('agt_1', { targetWorkspaceId: 'ws-2' }, { viaApiKey });
  });
});
