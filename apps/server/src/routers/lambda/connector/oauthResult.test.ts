// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { connectorRouter } from './index';

// `X-Workspace-Id` is verified against `workspace_members` in production. This
// suite builds its caller context by hand (and usually mocks the database), so a
// membership lookup is not part of what it asserts: the builder and the scoped
// role gate keep their pre-verification behaviour here. Real verification is
// covered by `workspaceAuth.test.ts` and `workspaceScope.content.test.ts`.
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { authedProcedure } = await import('@/libs/trpc/lambda');
  const { trpc } = await import('@/libs/trpc/lambda/init');
  const passThrough = trpc.middleware(async (opts: any) => opts.next());

  return {
    ...actual,
    lobeWorkspaceAuth: passThrough,
    requireWorkspaceRoleWhenScoped: () => passThrough,
    wsCompatProcedure: authedProcedure,
  };
});

const result = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/connector/stateStore', async (original) => ({
  ...(await original<object>()),
  readConnectorOAuthCompletion: result,
}));
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) => opts.next({ ctx: opts.ctx }),
}));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => ({}) },
}));
const caller = (userId = 'me', workspaceId?: string) =>
  connectorRouter.createCaller({ userId, workspaceId, serverDB: {} } as never);
afterEach(() => {
  vi.clearAllMocks();
});
describe('OAuth completion receipts', () => {
  it('returns only the exact outcome to the initiating user and scope', async () => {
    result.mockResolvedValue({
      lobeUserId: 'me',
      workspaceId: 'ws',
      connectorId: 'c',
      linkId: 'lnk_b',
      outcome: 'matchedExisting',
    });
    expect(await caller('me', 'ws').oauthResult({ flowId: 'state' })).toEqual({
      linkId: 'lnk_b',
      outcome: 'matchedExisting',
    });
    await expect(caller('other', 'ws').oauthResult({ flowId: 'state' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(caller('me').oauthResult({ flowId: 'state' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
  it('does not reveal expired or missing receipts', async () => {
    result.mockResolvedValue(null);
    await expect(caller().oauthResult({ flowId: 'expired' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
