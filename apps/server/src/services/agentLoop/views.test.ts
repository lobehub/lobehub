import { Code } from '@connectrpc/connect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import type { LockedTurn } from './state';
import { snapshot } from './views';

const deps = vi.hoisted(() => ({
  assertVisible: vi.fn(),
  assertAllowed: vi.fn(),
  getSnapshot: vi.fn(),
  readTurn: vi.fn(),
}));
vi.mock('@/server/routers/lambda/_helpers/operationReadGuard', () => ({
  assertOperationVisibleToCaller: deps.assertVisible,
}));
vi.mock('@/server/routers/lambda/aiAgent/guards', () => ({
  assertCanUseAgentRunConversation: vi.fn(),
  assertCanControlOperation: vi.fn(),
}));
vi.mock('./transaction', () => ({
  assertStillAuthorized: deps.assertAllowed,
  readTurn: deps.readTurn,
}));
vi.mock('./delivery', () => ({ viewService: () => ({ getSnapshot: deps.getSnapshot }) }));
vi.mock('./actionState', () => ({ loadActions: async () => [] }));
vi.mock('./code/ledger', () => ({ pendingCodeCalls: async () => [] }));
vi.mock('./external/terminal', () => ({ externalHead: vi.fn() }));

const caller = { workspaceId: 'ws', userId: 'reader' };
const deployment = {} as LoopDeployment;

function fixture() {
  const turn = {
    row: { id: 'op', topicId: 'topic', userId: 'owner', workspaceId: 'ws' },
    state: {
      epoch: 3,
      generation: 4,
      historyRev: 10,
      phase: 'dispatched',
      workerId: 'worker-1',
      checkpointStoreId: 'local',
      assistantMessageId: 'assistant',
    },
    db: {},
  } as unknown as LockedTurn;
  deps.readTurn.mockResolvedValue(turn);
  deps.getSnapshot.mockResolvedValue({
    operationId: 'op',
    scope: 'workspace',
    epoch: 3n,
    generation: 4n,
    historyRev: 10n,
    viewSeq: 8n,
    status: 'running',
    text: 'private text',
    attemptId: 'private attempt',
    messageId: 'private message',
    contextJson: 'private context',
  });
  return turn;
}
describe('scoped live snapshot handoff', () => {
  beforeEach(() => vi.resetAllMocks());
  it('uses only the host route and projects restricted observations even for an overbroad response', async () => {
    const result = await snapshot(fixture(), deployment, caller);
    expect(deps.getSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        workerId: 'worker-1',
        scope: 'workspace',
        userId: 'reader',
        workspaceId: 'ws',
      }),
    );
    expect(result).toMatchObject({
      text: '',
      viewSeq: 8,
      status: 'running',
      messageId: 'assistant',
      pendingActions: [],
    });
    expect(JSON.stringify(result)).not.toMatch(/private|worker-1/);
  });
  it('does not forward a local journal worker ID', async () => {
    const turn = fixture();
    delete turn.state.checkpointStoreId;
    await snapshot(turn, deployment, caller);
    expect(deps.getSnapshot.mock.calls[0][0].workerId).toBeUndefined();
  });
  it('rechecks access when the host loses visibility before the live reply', async () => {
    const turn = fixture();
    deps.assertVisible
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('lost access'));
    await expect(snapshot(turn, deployment, caller)).rejects.toThrow('lost access');
    expect(deps.getSnapshot).toHaveBeenCalledOnce();
  });
  it.each([{ epoch: 4 }, { workerId: 'worker-2' }, { generation: 5 }, { historyRev: 11 }])(
    'discards responses overtaken by %j',
    async (change) => {
      const turn = fixture();
      deps.readTurn.mockResolvedValue({ ...turn, state: { ...turn.state, ...change } });
      await expect(snapshot(turn, deployment, caller)).rejects.toMatchObject({
        code: Code.Aborted,
      });
    },
  );
});
