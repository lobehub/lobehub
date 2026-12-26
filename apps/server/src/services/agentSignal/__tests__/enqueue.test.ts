// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { enqueueAgentSignalSourceEvent } from '../enqueue';
import { resetAgentSignalUserGateCache } from '../featureGate';

const mocks = vi.hoisted(() => ({
  assertAgentUsableBy: vi.fn(),
  getUserPreference: vi.fn(),
  triggerRun: vi.fn(),
}));

vi.mock('@/database/server', () => ({ getServerDB: vi.fn(async () => ({})) }));
vi.mock('@/database/utils/agent-access', () => ({
  assertAgentUsableBy: mocks.assertAgentUsableBy,
}));
vi.mock('@/database/models/user', () => ({
  UserModel: class {
    getUserPreference = mocks.getUserPreference;
  },
}));
vi.mock('@/server/workflows/agentSignal', () => ({
  AgentSignalWorkflow: { triggerRun: mocks.triggerRun },
}));

const input = {
  payload: { agentId: 'agt-1', message: 'hi' },
  sourceId: 'm1',
  sourceType: 'agent.user.message',
} as never;

const labsOn = async () => ({ lab: { enableSelfLearning: true } });

beforeEach(() => {
  vi.clearAllMocks();
  resetAgentSignalUserGateCache();
  mocks.assertAgentUsableBy.mockResolvedValue(undefined);
  mocks.triggerRun.mockResolvedValue({ workflowRunId: 'wf-1' });
  mocks.getUserPreference.mockResolvedValue({ lab: { enableSelfLearning: true } });
});

describe('enqueueAgentSignalSourceEvent with rows already read this turn', () => {
  it('skips the agent assertion read for a known own agent', async () => {
    const result = await enqueueAgentSignalSourceEvent(
      input,
      { agentId: 'agt-1', userId: 'user-1' },
      {
        knownAgent: { id: 'agt-1', userId: 'user-1', visibility: 'private', workspaceId: null },
        userPreference: labsOn(),
      },
    );

    expect(result.accepted).toBe(true);
    expect(mocks.assertAgentUsableBy).not.toHaveBeenCalled();
    expect(mocks.getUserPreference).not.toHaveBeenCalled();
  });

  it('skips the agent assertion read for a known public workspace agent', async () => {
    const result = await enqueueAgentSignalSourceEvent(
      input,
      { agentId: 'agt-1', userId: 'member-1', workspaceId: 'ws-1' },
      {
        knownAgent: { id: 'agt-1', userId: 'owner-1', visibility: 'public', workspaceId: 'ws-1' },
        userPreference: labsOn(),
      },
    );

    expect(result.accepted).toBe(true);
    expect(mocks.assertAgentUsableBy).not.toHaveBeenCalled();
  });

  it('still asserts when the known agent is not usable by the caller', async () => {
    const result = await enqueueAgentSignalSourceEvent(
      input,
      { agentId: 'agt-1', userId: 'member-1', workspaceId: 'ws-1' },
      {
        knownAgent: { id: 'agt-1', userId: 'owner-1', visibility: 'private', workspaceId: 'ws-1' },
        userPreference: labsOn(),
      },
    );

    expect(result.accepted).toBe(true);
    expect(mocks.assertAgentUsableBy).toHaveBeenCalledWith(expect.anything(), 'agt-1', {
      userId: 'member-1',
      workspaceId: 'ws-1',
    });
  });

  it('gates closed when the shared preference read failed, without reading again', async () => {
    const result = await enqueueAgentSignalSourceEvent(
      input,
      { agentId: 'agt-1', userId: 'user-1' },
      { userPreference: Promise.reject(new Error('database unavailable')) },
    );

    expect(result.accepted).toBe(false);
    expect(mocks.triggerRun).not.toHaveBeenCalled();
    expect(mocks.getUserPreference).not.toHaveBeenCalled();
  });
});
