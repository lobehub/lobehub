import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isLoopOpenForNewTopics,
  isLoopSwitchUnreadable,
} from '@/business/server/agent-run/loopAccess';
import { useGoDeployment } from '@/server/modules/AgentLoop/deployment.testHelper';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import { wasAccepted } from '@/server/services/agentLoop/start/command';
import { hostBridge, LOOP_HOST_OBSERVER } from '@/server/utils/loopHostObservation';

import type { RunFacts } from '../runFacts';
import type { InternalExecAgentParams } from '../types';
import type { ExecAgentTurnDeps } from './execTurn';
import { resolveRunEngine } from './runEngine';
import { resolveRunAgent } from './runInit';
import { resolveRunStartingModel } from './topicModelPin';

vi.mock('@/business/server/agent-run/loopAccess', () => ({
  isLoopOpenForNewTopics: vi.fn(),
  isLoopSwitchUnreadable: vi.fn(),
}));
vi.mock('@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite', () => ({
  resolveProviderRelay: vi.fn(),
}));
vi.mock('@/server/services/agentLoop/start/command', () => ({ wasAccepted: vi.fn() }));
vi.mock('./runInit', () => ({ resolveRunAgent: vi.fn() }));
vi.mock('./topicModelPin', () => ({ resolveRunStartingModel: vi.fn() }));

const releaseUnusedHarness = vi.fn();
const invalidateTopic = vi.fn();

const engineOf = async (params: Partial<InternalExecAgentParams>) => {
  const run = await resolveRunEngine(
    {
      db: {},
      topicModel: { releaseUnusedHarness },
      userId: 'creator',
    } as unknown as ExecAgentTurnDeps,
    { appContext: { topicId: 'tpc' }, prompt: 'Hi', ...params } as InternalExecAgentParams,
    {
      runFacts: { invalidateTopic } as unknown as RunFacts,
      throwIfExecutionAborted: async () => {},
    },
  );
  return run.engine;
};

describe('resolveRunEngine', () => {
  useGoDeployment();
  beforeEach(() => {
    vi.clearAllMocks();
    releaseUnusedHarness.mockResolvedValue([]);
    vi.mocked(isLoopOpenForNewTopics).mockResolvedValue(true);
    vi.mocked(resolveProviderRelay).mockResolvedValue(undefined);
    vi.mocked(resolveRunAgent).mockResolvedValue({
      agentConfig: { chatConfig: { newTopicHarness: 'go-v1' } },
      resolvedAgentId: 'agt',
    } as never);
    vi.mocked(resolveRunStartingModel).mockResolvedValue({
      model: 'gpt-4o',
      provider: 'openai',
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

  describe('for a new topic', () => {
    const fresh = { appContext: undefined };
    const agent = (agentConfig: object) =>
      vi.mocked(resolveRunAgent).mockResolvedValue({
        agentConfig: { chatConfig: { newTopicHarness: 'go-v1' }, ...agentConfig },
        resolvedAgentId: 'agt',
      } as never);
    beforeEach(() => {
      vi.mocked(resolveRunStartingModel).mockResolvedValue({
        model: 'gpt-4o',
        provider: 'openai',
      } as never);
    });

    it.each([
      {},
      { trigger: 'api' },
      { trigger: 'cli' },
      { trigger: 'inbox' },
      { trigger: 'scm' },
      { trigger: 'notify' },
      { trigger: 'bot' },
      { trigger: 'task', loopSource: { kind: 'task', sourceId: 'run' } },
      { functionTools: [] },
      { clientCapabilities: ['go-v1'], interactiveStart: true },
    ])('starts on Go when its agent is set to it: %j', async (params) => {
      expect(await engineOf({ ...fresh, ...params } as never)).toBe('go-v1');
    });

    it.each([
      { trigger: 'agent_signal' },
      { trigger: 'eval' },
      { trigger: 'goal' },
      { trigger: 'verify' },
      { parentOperationId: 'op_parent' },
      { appContext: { isSubAgent: true } },
    ])('leaves the work of LobeHub itself on the previous engine: %j', async (params) => {
      expect(await engineOf({ ...fresh, ...params } as never)).toBe('legacy');
    });

    // Whoever sends did not necessarily choose the engine, so none of these is an error.
    it.each([
      { interactiveStart: true },
      { clientCapabilities: ['other'], interactiveStart: true },
      { autoStart: false },
      { functionTools: [{ name: 'look' }] },
      { appContext: { groupId: 'group' } },
    ])('starts on the previous engine when Go cannot run the request: %j', async (params) => {
      expect(await engineOf({ ...fresh, ...params } as never)).toBe('legacy');
    });

    it.each([
      { agencyConfig: { enableGraphMode: true, graph: { nodes: [] } } },
      { chatConfig: { enableGraphMode: true, graph: {}, newTopicHarness: 'go-v1' } },
      { agencyConfig: { heterogeneousProvider: { type: 'codex' } } },
    ])('starts on the previous engine when Go cannot run the agent: %j', async (config) => {
      agent(config);
      expect(await engineOf(fresh)).toBe('legacy');
    });

    it('starts on the previous engine while Go takes no new topics', async () => {
      vi.mocked(isLoopOpenForNewTopics).mockResolvedValue(false);
      expect(await engineOf(fresh)).toBe('legacy');
    });

    it('starts on the previous engine without a deployment, or with a model of the client', async () => {
      vi.mocked(resolveProviderRelay).mockResolvedValue({} as never);
      expect(await engineOf(fresh)).toBe('legacy');
      vi.mocked(resolveProviderRelay).mockResolvedValue(undefined);
      vi.unstubAllEnvs();
      expect(await engineOf(fresh)).toBe('legacy');
    });

    describe('counts the engine it got, and why', () => {
      const newTopic = vi.fn();
      beforeEach(() => {
        newTopic.mockReset();
        hostBridge[LOOP_HOST_OBSERVER] = {
          duration: vi.fn(),
          io: vi.fn(),
          newTopic,
          volume: vi.fn(),
        };
      });
      afterEach(() => {
        delete hostBridge[LOOP_HOST_OBSERVER];
      });
      const counted = async (params: object = {}) => {
        await engineOf({ ...fresh, ...params } as never);
        return newTopic.mock.calls.flat();
      };
      const closed = (unreadable: boolean) => {
        vi.mocked(isLoopOpenForNewTopics).mockResolvedValue(false);
        vi.mocked(isLoopSwitchUnreadable).mockReturnValue(unreadable);
      };

      it.each([
        ['chosen', {}],
        ['group', { appContext: { groupId: 'group' } }],
        ['no_auto_start', { autoStart: false }],
        ['caller_tools', { functionTools: [{ name: 'look' }] }],
        ['old_client', { interactiveStart: true }],
        ['visitor', { isolatedVisitorUserId: 'visitor' }],
      ])('%s, by the request', async (reason, params) => {
        expect(await counted(params)).toEqual([reason]);
      });

      it.each([
        ['graph_agent', { agencyConfig: { enableGraphMode: true, graph: { nodes: [] } } }],
        ['external_agent', { agencyConfig: { heterogeneousProvider: { type: 'codex' } } }],
      ])('%s, by the agent', async (reason, config) => {
        agent(config);
        expect(await counted()).toEqual([reason]);
      });

      it('no_model and client_relay, by the model', async () => {
        vi.mocked(resolveProviderRelay).mockResolvedValue({} as never);
        expect(await counted()).toEqual(['client_relay']);
        vi.mocked(resolveRunStartingModel).mockResolvedValue({ model: 'gpt-4o' } as never);
        expect(await counted()).toEqual(['client_relay', 'no_model']);
      });

      it('tells a closed switch from one that nobody can read', async () => {
        closed(false);
        expect(await counted()).toEqual(['switch_off']);
        closed(true);
        expect(await counted()).toEqual(['switch_off', 'switch_unreadable']);
      });

      it('blames the switch only for topics that nothing else keeps off Go', async () => {
        closed(false);
        expect(await counted({ interactiveStart: true })).toEqual(['old_client']);
      });

      it('not_deployed, whatever else applies', async () => {
        vi.unstubAllEnvs();
        await counted();
        await counted({ isolatedVisitorUserId: 'visitor' });
        expect(await counted({ appContext: { groupId: 'group' } })).toEqual(
          Array.from({ length: 3 }, () => 'not_deployed'),
        );
      });

      it('leaves out other agents, the work of LobeHub itself and topics that exist', async () => {
        await counted({ trigger: 'goal' });
        await counted({ isolatedVisitorUserId: 'visitor', trigger: 'goal' });
        await counted({ appContext: { topicId: 'tpc' }, isolatedVisitorUserId: 'visitor' });
        vi.mocked(resolveRunStartingModel).mockResolvedValueOnce({
          model: 'gpt-4o',
          provider: 'openai',
          topic: { metadata: {} },
        } as never);
        await counted({ appContext: { topicId: 'tpc' } });
        agent({ chatConfig: {} });
        await counted({ isolatedVisitorUserId: 'visitor' });
        expect(await counted()).toEqual([]);
      });
    });

    it('asks nothing about Go for an agent that is not set to it', async () => {
      agent({ chatConfig: {} });
      expect(await engineOf(fresh)).toBe('legacy');
      expect(isLoopOpenForNewTopics).not.toHaveBeenCalled();
      expect(resolveProviderRelay).not.toHaveBeenCalled();
    });
  });

  it('keeps a bound topic on Go while no new topics start there', async () => {
    vi.mocked(isLoopOpenForNewTopics).mockResolvedValue(false);
    expect(await engineOf({})).toBe('go-v1');
    expect(releaseUnusedHarness).not.toHaveBeenCalled();
  });

  it('gives a bound topic back only when it was created ahead of a turn that Go cannot run', async () => {
    const old = { interactiveStart: true };
    expect(await engineOf(old)).toBe('go-v1');
    expect(invalidateTopic).not.toHaveBeenCalled();
    releaseUnusedHarness.mockResolvedValue([{ id: 'tpc' }]);
    expect(await engineOf(old)).toBe('legacy');
    expect(releaseUnusedHarness).toHaveBeenLastCalledWith('tpc');
    expect(invalidateTopic).toHaveBeenCalledWith('tpc');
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
