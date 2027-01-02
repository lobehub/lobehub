// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveAgentCreator } from './creator';

const mocks = vi.hoisted(() => ({
  assertAgentUsableBy: vi.fn(),
  findOwnOperationById: vi.fn(),
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    findOwnOperationById = mocks.findOwnOperationById;
  },
}));
vi.mock('@/database/utils/agent-access', () => ({
  assertAgentUsableBy: mocks.assertAgentUsableBy,
}));

const ctx = { db: {} as any, userId: 'user_1', workspaceId: 'ws_1' };
const running = { agentId: 'agt_run', status: 'running', userId: 'user_1' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertAgentUsableBy.mockResolvedValue(undefined);
  mocks.findOwnOperationById.mockResolvedValue(running);
});

describe('resolveAgentCreator', () => {
  it('records nobody for a person', async () => {
    await expect(resolveAgentCreator(ctx)).resolves.toBeUndefined();
  });

  it('takes the agent of the named run, not the agent the caller names', async () => {
    await expect(
      resolveAgentCreator(ctx, { agentId: 'agt_claimed', operationId: 'op_1' }),
    ).resolves.toEqual({ agentId: 'agt_run', operationId: 'op_1' });
  });

  it("prefers the run of the request's own token", async () => {
    const oidcAuth = { operation_id: 'op_token', purpose: 'hetero-operation' };

    await expect(
      resolveAgentCreator({ ...ctx, oidcAuth }, { operationId: 'op_claimed' }),
    ).resolves.toEqual({ agentId: 'agt_run', operationId: 'op_token' });
    expect(mocks.findOwnOperationById).toHaveBeenCalledWith('op_token');
  });

  it.each([
    ['an ended run', { ...running, status: 'done' }],
    ["another member's run", { ...running, userId: 'user_2' }],
  ])('records nobody for %s, whatever agent is named', async (_, operation) => {
    mocks.findOwnOperationById.mockResolvedValue(operation);

    await expect(
      resolveAgentCreator(ctx, { agentId: 'agt_claimed', operationId: 'op_1' }),
    ).resolves.toBeUndefined();
  });

  it('falls back to a usable named agent when the server has no such run', async () => {
    mocks.findOwnOperationById.mockResolvedValue(undefined);

    await expect(
      resolveAgentCreator(ctx, { agentId: 'agt_local', operationId: 'op_local' }),
    ).resolves.toEqual({ agentId: 'agt_local' });
    expect(mocks.assertAgentUsableBy).toHaveBeenCalledWith(ctx.db, 'agt_local', {
      userId: 'user_1',
      workspaceId: 'ws_1',
    });
  });

  it('records nobody, and does not fail, when the named agent is not usable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.assertAgentUsableBy.mockRejectedValue(new Error('NOT_FOUND'));

    await expect(resolveAgentCreator(ctx, { agentId: 'agt_foreign' })).resolves.toBeUndefined();
  });
});
