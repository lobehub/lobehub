import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RuntimeExecutorContext } from '../context';
import { ServerToolTransport } from './ServerToolTransport';

const mocks = vi.hoisted(() => ({ getAgentVisibility: vi.fn(), getRunAgentAccess: vi.fn() }));
vi.mock('@/database/models/agent', () => ({
  AgentModel: class {
    getAgentVisibility = mocks.getAgentVisibility;
    getRunAgentAccess = mocks.getRunAgentAccess;
  },
}));

const resolve = (mode: 'batch' | 'single', context: Partial<RuntimeExecutorContext> = {}) => {
  const transport = new ServerToolTransport({
    operationId: 'op',
    serverDB: {},
    stepIndex: 1,
    userId: 'owner',
    ...context,
  } as unknown as RuntimeExecutorContext);
  return transport['resolveAgentAccess']({
    mode,
    state: { origin: { agentId: 'agent', topicId: 'topic', workspaceId: 'ws' } },
  } as never);
};

describe('ServerToolTransport agent access', () => {
  beforeEach(() => {
    mocks.getAgentVisibility.mockReset().mockResolvedValue('private');
    mocks.getRunAgentAccess.mockReset();
  });

  it.each(['batch', 'single'] as const)(
    'keeps the owner’s private data out of a colleague’s run in %s calls',
    async (mode) => {
      mocks.getRunAgentAccess.mockResolvedValue({ answersSomeoneElse: true, visibility: 'public' });
      expect(await resolve(mode)).toEqual({ agentVisibility: 'public', answersSomeoneElse: true });
      expect(mocks.getRunAgentAccess).toHaveBeenCalledWith('agent', 'topic');
    },
  );

  it('leaves the owner’s own run as it was', async () => {
    mocks.getRunAgentAccess.mockResolvedValue({ answersSomeoneElse: false, visibility: 'private' });
    expect(await resolve('single')).toMatchObject({ agentVisibility: 'private' });
    expect(await resolve('batch')).toEqual({});
  });

  it('leaves a share visitor’s run to its own gate', async () => {
    const agentShareVisitor = { shareId: 's', visitorUserId: 'v' } as never;
    expect(await resolve('single', { agentShareVisitor })).toEqual({ agentVisibility: 'private' });
    expect(mocks.getRunAgentAccess).not.toHaveBeenCalled();
  });
});
