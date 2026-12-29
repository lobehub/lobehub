import { beforeEach, describe, expect, it, vi } from 'vitest';

import { isLoopOpenForNewTopics } from '@/business/server/agent-run/loopAccess';
import { useGoDeployment } from '@/server/modules/AgentLoop/deployment.testHelper';
import { isGoLlmRelayReady } from '@/server/modules/AgentRuntime/llmRelay/deployment';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import { wasAccepted } from '@/server/services/agentLoop/start/command';

import type { RunFacts } from '../runFacts';
import type { InternalExecAgentParams } from '../types';
import type { ExecAgentTurnDeps } from './execTurn';
import { resolveRunEngine } from './runEngine';
import { resolveRunAgent } from './runInit';
import { resolveRunStartingModel } from './topicModelPin';

vi.mock('@/business/server/agent-run/loopAccess', () => ({ isLoopOpenForNewTopics: vi.fn() }));
vi.mock('@/server/modules/AgentRuntime/llmRelay/deployment', () => ({
  isGoLlmRelayReady: vi.fn(),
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

    it('starts on the previous engine without a deployment', async () => {
      vi.unstubAllEnvs();
      expect(await engineOf(fresh)).toBe('legacy');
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

      // It follows the runs of Go and drops the calls that they hand out.
      it('starts on the previous engine for a client from before', async () => {
        const before = device('llm_relay@1', 'llm_client_wait@1');
        expect(await engineOf({ ...fresh, ...before })).toBe('legacy');
      });

      it('starts on the previous engine when clients follow Go at a gateway that passes no calls on', async () => {
        vi.mocked(isGoLlmRelayReady).mockReturnValue(false);
        expect(await engineOf({ ...fresh, ...current })).toBe('legacy');
        expect(await engineOf(fresh)).toBe('legacy');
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
