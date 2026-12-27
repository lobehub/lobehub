import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as HeteroDispatchUtils from './utils';

const mocks = vi.hoisted(() => ({
  failHeteroDispatch: vi.fn(),
  mergeMetadata: vi.fn(),
  notifyInboxReady: vi.fn(),
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    mergeMetadata = mocks.mergeMetadata;
  },
}));
vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createStreamEventManager: () => ({ publishAgentRuntimeInit: vi.fn(async () => {}) }),
}));
vi.mock('@/business/server/agentInboxQueued', () => ({
  onAgentInboxRunQueued: mocks.notifyInboxReady,
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  afterUnscoped: (work: () => unknown) => void work(),
}));
vi.mock('./utils', async (importOriginal) => ({
  ...(await importOriginal<typeof HeteroDispatchUtils>()),
  failHeteroDispatch: mocks.failHeteroDispatch,
}));

const { queueToExternalInbox } = await import('./inbox');

const deps = {
  db: {},
  messageModel: { updateMetadata: vi.fn(async () => {}) },
  userId: 'user_1',
  workspaceId: undefined,
} as any;
const run = {
  agentId: 'agt_dot',
  assistantMessageId: 'asst_1',
  operationId: 'op_1',
  topicId: 'tpc_1',
  userMessageId: 'msg_1',
};
const params = {
  channel: true,
  heteroType: 'external',
  marker: { assistantMessageId: 'asst_1', operationId: 'op_1' },
  persistOperationMetadata: async () => {},
  prompt: 'hello',
};

describe('queueToExternalInbox', () => {
  beforeEach(() => vi.clearAllMocks());

  it('tells the deployment about the queued run, once it is queued', async () => {
    mocks.mergeMetadata.mockResolvedValue(true);

    expect(await queueToExternalInbox(deps, run, params)).toBeUndefined();

    expect(mocks.notifyInboxReady).toHaveBeenCalledWith({
      agentId: 'agt_dot',
      channel: true,
      queuedAt: expect.any(String),
      runId: 'op_1',
    });
    const [{ queuedAt }] = mocks.notifyInboxReady.mock.calls[0];
    expect(mocks.mergeMetadata).toHaveBeenCalledWith('op_1', {
      externalInbox: {
        channel: true,
        marker: params.marker,
        prompt: 'hello',
        queuedAt,
        state: 'pending',
      },
    });
  });

  it('tells no one when the run could not be queued', async () => {
    mocks.mergeMetadata.mockResolvedValue(false);
    mocks.failHeteroDispatch.mockResolvedValue({ success: false });

    expect(await queueToExternalInbox(deps, run, params)).toEqual({ success: false });
    expect(mocks.notifyInboxReady).not.toHaveBeenCalled();
  });
});
