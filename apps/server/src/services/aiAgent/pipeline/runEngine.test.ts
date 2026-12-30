import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isAgentRuntimeOpenForNewTopics,
  isAgentRuntimeSwitchUnreadable,
} from '@/business/server/agent-run/agentRuntimeAccess';
import { isGoLlmRelayReady } from '@/server/modules/AgentRuntime/llmRelay/deployment';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { wasAccepted } from '@/server/services/goAgentRuntime/start/command';

import type { RunFacts } from '../runFacts';
import type { InternalExecAgentParams } from '../types';
import type { ExecAgentTurnDeps } from './execTurn';
import { resolveRunEngine } from './runEngine';
import { resolveRunAgent } from './runInit';
import { resolveRunStartingModel } from './topicModelPin';

vi.mock('@/business/server/agent-run/agentRuntimeAccess', () => ({
  agentRuntimeRollout: vi.fn(() => ({ 'existing-topics': 0, 'new-topics': 0 })),
  isAgentRuntimeOpenForNewTopics: vi.fn(),
  isAgentRuntimeSwitchUnreadable: vi.fn(),
}));
vi.mock('@/server/modules/AgentRuntime/llmRelay/deployment', () => ({
  isGoLlmRelayReady: vi.fn(),
}));
vi.mock('@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite', () => ({
  resolveProviderRelay: vi.fn(),
}));
vi.mock('@/server/services/goAgentRuntime/start/command', () => ({ wasAccepted: vi.fn() }));
vi.mock('./runInit', () => ({ resolveRunAgent: vi.fn() }));
vi.mock('./topicModelPin', () => ({ resolveRunStartingModel: vi.fn() }));

const releaseUnusedHarness = vi.fn();
const invalidateTopic = vi.fn();

const runOf = (params: Partial<InternalExecAgentParams>) =>
  resolveRunEngine(
    {
      db: {},
      topicModel: { releaseUnusedHarness },
      userId: 'creator',
    } as unknown as ExecAgentTurnDeps,
    { appContext: { topicId: 'tpc' }, prompt: 'Hi', ...params } as InternalExecAgentParams,
    {
      runFacts: { anonymousId: () => 'run', invalidateTopic } as unknown as RunFacts,
      throwIfExecutionAborted: async () => {},
    },
  );
const engineOf = async (params: Partial<InternalExecAgentParams>) => (await runOf(params)).engine;

describe('resolveRunEngine', () => {
  useGoDeployment();
  beforeEach(() => {
    vi.clearAllMocks();
    releaseUnusedHarness.mockResolvedValue([]);
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(true);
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

  // A client shows what it knows of a run. The agent and the topic choose the engine.
  it.each([
    ['the web', { clientIds: { userMessageId: 'msg_1' } }],
    ['the CLI', { trigger: 'cli' }],
    ['an app that knows no ids', {}],
    ['a page that runs models', { llmExecutor: { capabilities: ['llm_relay@1'] } }],
    ['a visitor', { shareGate: { agentId: 'agt', shareId: 'share', visitorUserId: 'visitor' } }],
  ])('is the same whether or not %s knows the Go engine', async (_client, sent) => {
    vi.mocked(resolveProviderRelay).mockResolvedValue({ runtimeProvider: 'ollama' });
    vi.mocked(isGoLlmRelayReady).mockReturnValue(true);
    const { shareGate } = sent as { shareGate?: object };
    const agentConfig = { chatConfig: { newTopicHarness: 'go-v1' } };
    vi.mocked(resolveRunAgent).mockResolvedValue({
      agentConfig,
      resolvedAgentId: 'agt',
      shareGate,
    } as never);
    const starting = { model: 'gpt-4o', provider: 'openai' };
    const topics = [undefined, {}, { harness: 'go-v1' }, { harness: 'legacy' }];
    for (const metadata of topics) {
      vi.mocked(resolveRunStartingModel).mockResolvedValue({
        ...starting,
        topic: metadata && { metadata },
      } as never);
      const engines = await Promise.all(
        [undefined, [], ['other'], ['go-v1']].map((clientCapabilities) =>
          engineOf({
            ...(!metadata && { appContext: undefined }),
            clientCapabilities,
            interactiveStart: true,
            ...sent,
          } as never),
        ),
      );
      expect(new Set(engines).size, JSON.stringify(metadata)).toBe(1);
      if (!metadata || metadata.harness === 'go-v1') expect(engines[0]).toBe('go-v1');
    }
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
      { trigger: 'task', turnSource: { kind: 'task', sourceId: 'run' } },
      { functionTools: [] },
      { interactiveStart: true },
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
      vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
      expect(await engineOf(fresh)).toBe('legacy');
    });

    it('starts on the previous engine without a deployment', async () => {
      vi.unstubAllEnvs();
      expect(await engineOf(fresh)).toBe('legacy');
    });

    describe('says which engine it got, and why', () => {
      const outcome = async (params: object = {}) =>
        (await runOf({ ...fresh, ...params } as never)).newTopic;
      const closed = (unreadable: boolean) => {
        vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
        vi.mocked(isAgentRuntimeSwitchUnreadable).mockReturnValue(unreadable);
      };

      it.each([
        ['chosen', {}],
        ['group', { appContext: { groupId: 'group' } }],
        ['no_auto_start', { autoStart: false }],
        ['caller_tools', { functionTools: [{ name: 'look' }] }],
        ['visitor', { isolatedVisitorUserId: 'visitor' }],
      ])('%s, by the request', async (reason, params) => {
        expect(await outcome(params)).toBe(reason);
      });

      it.each([
        ['graph_agent', { agencyConfig: { enableGraphMode: true, graph: { nodes: [] } } }],
        ['external_agent', { agencyConfig: { heterogeneousProvider: { type: 'codex' } } }],
      ])('%s, by the agent', async (reason, config) => {
        agent(config);
        expect(await outcome()).toBe(reason);
      });

      it('no_model and client_relay, by the model', async () => {
        // The device of the user runs it, unless nothing hands the calls over.
        vi.mocked(resolveProviderRelay).mockResolvedValue({ runtimeProvider: 'ollama' });
        vi.mocked(isGoLlmRelayReady).mockReturnValue(true);
        expect(await outcome()).toBe('chosen');
        vi.mocked(isGoLlmRelayReady).mockReturnValue(false);
        expect(await outcome()).toBe('client_relay');
        vi.mocked(resolveRunStartingModel).mockResolvedValue({ model: 'gpt-4o' } as never);
        expect(await outcome()).toBe('no_model');
      });

      it('tells a closed switch from one that nobody can read', async () => {
        closed(false);
        expect(await outcome()).toBe('switch_off');
        closed(true);
        expect(await outcome()).toBe('switch_unreadable');
      });

      it('blames the switch only for topics that nothing else keeps off Go', async () => {
        closed(false);
        expect(await outcome({ autoStart: false })).toBe('no_auto_start');
      });

      it('not_deployed, whatever else applies', async () => {
        vi.unstubAllEnvs();
        for (const params of [
          {},
          { isolatedVisitorUserId: 'visitor' },
          { appContext: { groupId: 'group' } },
        ])
          expect(await outcome(params)).toBe('not_deployed');
      });

      it('leaves out other agents, the work of LobeHub itself and topics that exist', async () => {
        const existing = { appContext: { topicId: 'tpc' } };
        for (const params of [
          { trigger: 'goal' },
          { isolatedVisitorUserId: 'visitor', trigger: 'goal' },
          { ...existing, isolatedVisitorUserId: 'visitor' },
        ])
          expect(await outcome(params)).toBeUndefined();
        vi.mocked(resolveRunStartingModel).mockResolvedValueOnce({
          model: 'gpt-4o',
          provider: 'openai',
          topic: { metadata: {} },
        } as never);
        expect(await outcome(existing)).toBeUndefined();
        agent({ chatConfig: {} });
        expect(await outcome({ isolatedVisitorUserId: 'visitor' })).toBeUndefined();
        expect(await outcome()).toBeUndefined();
      });
    });

    describe('with a model that only a device of the user reaches', () => {
      const device = (...capabilities: string[]) => ({
        llmExecutor: { capabilities, clientId: 'tab', providers: ['ollama'] },
      });
      const current = device('llm_relay@1', 'llm_client_wait@1', 'go_llm_relay@1');
      beforeEach(() => {
        vi.mocked(resolveProviderRelay).mockResolvedValue({ runtimeProvider: 'ollama' });
        vi.mocked(isGoLlmRelayReady).mockReturnValue(true);
      });

      it('starts on Go when the client can run it, or when none is there yet', async () => {
        expect(await engineOf({ ...fresh, ...current })).toBe('go-v1');
        // Such as a task. It waits until a client comes.
        expect(await engineOf(fresh)).toBe('go-v1');
      });

      it('starts on Go for a client from before, which runs the calls as well', async () => {
        const before = device('llm_relay@1', 'llm_client_wait@1');
        expect(await engineOf({ ...fresh, ...before })).toBe('go-v1');
      });

      it('starts on the previous engine when clients follow Go at a gateway that passes no calls on', async () => {
        vi.mocked(isGoLlmRelayReady).mockReturnValue(false);
        expect(await engineOf({ ...fresh, ...current })).toBe('legacy');
        expect(await engineOf(fresh)).toBe('legacy');
      });
    });

    it('asks nothing about models for an agent that is not set to Go, while no share is set', async () => {
      agent({ chatConfig: {} });
      expect(await runOf(fresh)).toMatchObject({ engine: 'legacy', note: undefined });
      expect(resolveProviderRelay).not.toHaveBeenCalled();
    });
  });

  describe('while the emergency switch is closed', () => {
    const branch = { turnBranch: { activeTurnId: null, generation: 1, historyRev: 1, id: 'b' } };
    const topicWith = (metadata: object) =>
      vi
        .mocked(resolveRunStartingModel)
        .mockResolvedValue({ model: 'gpt-4o', provider: 'openai', topic: { metadata } } as never);
    beforeEach(() => {
      vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
      vi.mocked(isAgentRuntimeSwitchUnreadable).mockReturnValue(false);
      topicWith({ harness: 'go-v1', ...branch });
    });

    it('takes a topic of Go back for its next round, and gives it to Go once it is open again', async () => {
      // Nothing is recorded, so the choice is still there afterwards.
      expect(await runOf({})).toMatchObject({ engine: 'legacy', leavesGo: true, round: undefined });
      expect(releaseUnusedHarness).not.toHaveBeenCalled();
      topicWith({ harness: 'go-v1' });
      expect(await engineOf({})).toBe('legacy');
      vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(true);
      expect(await engineOf({})).toBe('go-v1');
    });

    it('leaves a topic on the engine of its last round when nobody can read the switch', async () => {
      vi.mocked(isAgentRuntimeSwitchUnreadable).mockReturnValue(true);
      expect(await engineOf({})).toBe('go-v1');
      // The previous engine had the last round, or there was none.
      topicWith({ harness: 'go-v1' });
      expect(await engineOf({})).toBe('legacy');
    });

    it('still returns the first result of a command Go took before', async () => {
      vi.mocked(wasAccepted).mockResolvedValue(true);
      expect(await runOf({ commandId: 'command', trigger: 'chat' })).toMatchObject({
        engine: 'go-v1',
        replayOnly: true,
      });
    });
  });

  describe('when the agent or the topic was switched', () => {
    const at = '2026-12-29T00:00:00.000Z';
    const later = '2026-12-29T01:00:00.000Z';
    const set = (chatConfig: object, metadata: object) => {
      vi.mocked(resolveRunAgent).mockResolvedValue({
        agentConfig: { chatConfig },
        resolvedAgentId: 'agt',
      } as never);
      vi.mocked(resolveRunStartingModel).mockResolvedValue({
        model: 'gpt-4o',
        provider: 'openai',
        topic: { agentId: 'agt', metadata },
      } as never);
    };
    const alwaysNew = {
      allTopicsHarnessChange: { at, to: 'go-v1' },
      harnessForAllTopics: true,
      newTopicHarness: 'go-v1',
    };
    const alwaysOld = {
      allTopicsHarnessChange: { at, to: 'legacy' },
      newTopicHarness: 'legacy',
    };

    it('follows the agent, and records what brought the engine', async () => {
      set(alwaysNew, {});
      expect(await engineOf({})).toBe('go-v1');
      set(alwaysOld, { harness: 'go-v1' });
      expect(await runOf({})).toMatchObject({
        engine: 'legacy',
        leavesGo: true,
        round: { change: { at, by: 'agt', source: 'agent', to: 'legacy' }, harness: 'legacy' },
      });
    });

    it('follows a topic that was switched later than its agent', async () => {
      const own = (to: string) => ({ harnessUpgrade: { at: later, by: 'u', source: 'user', to } });
      set(alwaysNew, { harness: 'go-v1', ...own('legacy') });
      expect(await runOf({})).toMatchObject({ engine: 'legacy', round: { harness: 'legacy' } });
      set(alwaysOld, own('go-v1'));
      expect(await engineOf({})).toBe('go-v1');
    });

    it('leaves a topic where it is when only its agent wants to move it and Go cannot run it', async () => {
      set(alwaysNew, {});
      expect(await runOf({ autoStart: false })).toMatchObject({ engine: 'legacy' });
      expect((await runOf({ autoStart: false })).round).toBeUndefined();
      // Somebody chose it for the topic, so the turn is refused with a hint.
      set({}, { harnessUpgrade: { at, by: 'u', source: 'user', to: 'go-v1' } });
      expect(await engineOf({ autoStart: false })).toBe('go-v1');
    });

    it.each([
      ['an answer', { resumeApproval: { decision: 'approved' } }],
      ['a child', { parentOperationId: 'op_parent' }],
      ['a reserved start', { reservedOperationId: 'op_reserved' }],
    ])('leaves %s with the round of the previous engine it belongs to', async (_name, params) => {
      set(alwaysNew, {});
      expect(await engineOf(params as never)).toBe('legacy');
    });

    it('gives the repair of what the previous engine delivered to the engine chosen since', async () => {
      set(alwaysNew, {});
      const turnSource = { kind: 'verify', sourceId: 'repair:op_parent' };
      expect(await engineOf({ parentOperationId: 'op_parent', turnSource } as never)).toBe('go-v1');
    });
  });

  it('starts what was reserved on the Go engine there, whatever was chosen since', async () => {
    const reservedOperationId = `op_1798459200000_agt_a_tpc_b_go_${'a'.repeat(32)}`;
    const back = { at: '2026-12-29T00:00:00.000Z', by: 'u', source: 'user', to: 'legacy' };
    vi.mocked(resolveRunStartingModel).mockResolvedValue({
      model: 'gpt-4o',
      topic: { metadata: { harness: 'go-v1', harnessUpgrade: back } },
    } as never);
    expect(await engineOf({})).toBe('legacy');
    expect(await engineOf({ reservedOperationId })).toBe('go-v1');
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
    expect(await engineOf({ reservedOperationId })).toBe('go-v1');
    // Without the engine there is nobody else to run it.
    vi.unstubAllEnvs();
    expect(await engineOf({ reservedOperationId })).toBe('legacy');
  });

  it('takes the reason for the engine of a reserved start from whoever reserved it', async () => {
    const hit = { by: 'draw_hit', percent: 5, share: 'existing-topics' } as const;
    const miss = { ...hit, by: 'draw_miss' } as const;
    const onGo = `op_1798459200000_agt_a_tpc_b_go_${'a'.repeat(32)}`;
    const upgrade = { at: '2026-12-29T00:00:00.000Z', by: 'existing-topics', source: 'rollout' };
    vi.mocked(resolveRunStartingModel).mockResolvedValue({
      model: 'gpt-4o',
      topic: { metadata: { harness: 'go-v1', harnessUpgrade: upgrade } },
    } as never);

    const started = { engineDecision: { note: hit }, reservedOperationId: onGo };
    expect(await runOf(started)).toMatchObject({ engine: 'go-v1', note: hit });
    expect(await runOf({ reservedOperationId: onGo })).toMatchObject({ note: { by: 'rollout' } });
    const kept = { engineDecision: { note: miss }, reservedOperationId: 'op_reserved' };
    expect(await runOf(kept)).toMatchObject({ engine: 'legacy', note: miss });
  });

  it('says that somebody chose the engine once the agent of a brought topic asks for it', async () => {
    const at = '2026-12-29T00:00:00.000Z';
    const upgrade = { at, by: 'existing-topics', source: 'rollout', to: 'go-v1' };
    vi.mocked(resolveRunStartingModel).mockResolvedValue({
      model: 'gpt-4o',
      provider: 'openai',
      topic: { metadata: { harness: 'go-v1', harnessUpgrade: upgrade } },
    } as never);
    expect(await runOf({})).toMatchObject({ engine: 'go-v1', note: { by: 'rollout' } });

    vi.mocked(resolveRunAgent).mockResolvedValue({
      agentConfig: {
        chatConfig: {
          allTopicsHarnessChange: { at: '2026-12-30T00:00:00.000Z', to: 'go-v1' },
          harnessForAllTopics: true,
          newTopicHarness: 'go-v1',
        },
      },
      resolvedAgentId: 'agt',
    } as never);
    expect(await runOf({})).toMatchObject({ engine: 'go-v1', note: { by: 'chosen' } });
  });

  it('gives a bound topic back only when it was created ahead of a turn that Go cannot run', async () => {
    const old = { autoStart: false };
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
