import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useGoDeployment } from '@/server/modules/AgentLoop/deployment.testHelper';
import { wasAccepted } from '@/server/services/agentLoop/start/command';

import type { RunFacts } from '../runFacts';
import type { InternalExecAgentParams } from '../types';
import type { ExecAgentTurnDeps } from './execTurn';
import { resolveRunEngine } from './runEngine';
import { resolveRunAgent } from './runInit';
import { resolveRunStartingModel } from './topicModelPin';

vi.mock('@/server/services/agentLoop/start/command', () => ({ wasAccepted: vi.fn() }));
vi.mock('./runInit', () => ({ resolveRunAgent: vi.fn() }));
vi.mock('./topicModelPin', () => ({ resolveRunStartingModel: vi.fn() }));

const engineOf = async (params: Partial<InternalExecAgentParams>) => {
  const run = await resolveRunEngine(
    { db: {}, userId: 'creator' } as ExecAgentTurnDeps,
    { appContext: { topicId: 'tpc' }, prompt: 'Hi', ...params } as InternalExecAgentParams,
    { runFacts: {} as RunFacts, throwIfExecutionAborted: async () => {} },
  );
  return run.engine;
};

describe('resolveRunEngine', () => {
  useGoDeployment();
  beforeEach(() => {
    vi.mocked(resolveRunAgent).mockResolvedValue({
      agentConfig: { chatConfig: { newTopicHarness: 'go-v1' } },
      resolvedAgentId: 'agt',
    } as never);
    vi.mocked(resolveRunStartingModel).mockResolvedValue({
      model: 'gpt-4o',
      topic: { metadata: { harness: 'go-v1' } },
    } as never);
  });

  it('follows the engine of the topic', async () => {
    expect(await engineOf({})).toBe('go-v1');
  });

  // Only the previous engine keeps the context of the owner out of the turn.
  it('gives a turn of an isolated visitor to the previous engine', async () => {
    expect(await engineOf({ isolatedVisitorUserId: 'visitor' })).toBe('legacy');
  });

  // The Go engine takes the models, files and fees of a run from the owner of the agent.
  it.each([
    ['legacy', 'the visitor', { provider: 'lobehub', workspaceId: null }],
    ['go-v1', 'the owner', undefined],
  ])('uses %s for a shared agent whose runs %s pays for', async (engine, _payer, visitorScope) => {
    vi.mocked(resolveRunAgent).mockResolvedValue({
      agentConfig: { chatConfig: { newTopicHarness: 'go-v1' } },
      resolvedAgentId: 'agt',
      shareGate: { agentId: 'agt', shareId: 'share', visitorScope, visitorUserId: 'visitor' },
    } as never);
    expect(await engineOf({})).toBe(engine);
  });

  // Only the previous engine hands a call back to whoever started the run.
  it('starts a conversation on the previous engine when the caller brings its own tools', async () => {
    vi.mocked(resolveRunStartingModel).mockResolvedValue({ model: 'gpt-4o' } as never);
    const run = { appContext: undefined, trigger: 'api' };
    expect(await engineOf(run)).toBe('go-v1');
    expect(await engineOf({ ...run, functionTools: [] })).toBe('go-v1');
    expect(await engineOf({ ...run, functionTools: [{ name: 'look' }] })).toBe('legacy');
  });

  it('asks whether the Go engine took the command of a new conversation', async () => {
    vi.mocked(resolveRunAgent).mockResolvedValue({
      agentConfig: {},
      resolvedAgentId: 'agt',
    } as never);
    vi.mocked(resolveRunStartingModel).mockResolvedValue({ model: 'gpt-4o' } as never);
    const run = { appContext: undefined, commandId: 'command', trigger: 'chat' };
    vi.mocked(wasAccepted).mockResolvedValue(true);
    expect(await engineOf(run)).toBe('go-v1');
    expect(wasAccepted).toHaveBeenCalledOnce();
  });

  describe('where the Go engine is not deployed', () => {
    beforeEach(() => {
      vi.unstubAllEnvs();
      vi.mocked(wasAccepted).mockClear();
    });

    // The preference may be left from a deployment, copied or written by a tool.
    it('starts every conversation on the previous engine, without a look at older commands', async () => {
      vi.mocked(resolveRunStartingModel).mockResolvedValue({ model: 'gpt-4o' } as never);
      const run = { appContext: undefined, commandId: 'command', trigger: 'chat' };
      expect(await engineOf(run)).toBe('legacy');
      expect(wasAccepted).not.toHaveBeenCalled();
    });

    // Clients that know the Go engine keep sending what only it reads.
    it('goes on with a conversation of the Go engine on the previous one', async () => {
      const run = { clientCapabilities: ['go-v1' as const], commandId: 'command', trigger: 'cli' };
      expect(await engineOf(run)).toBe('legacy');
      expect(await engineOf({})).toBe('legacy');
      expect(wasAccepted).not.toHaveBeenCalled();
    });
  });
});
