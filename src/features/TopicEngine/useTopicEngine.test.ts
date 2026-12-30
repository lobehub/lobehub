import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { topicService } from '@/services/topic';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { useUserStore } from '@/store/user';

import { topicEngineStates } from './state';
import { topicEngineNote, useTopicEngine, useTopicEngineChoice } from './useTopicEngine';

const server = vi.hoisted(() => ({ serverConfig: {} as Record<string, unknown> }));
vi.mock('@/store/serverConfig', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useServerConfigStore: (selector: (state: typeof server) => unknown) => selector(server),
}));

const onGo = { chatConfig: { newTopicHarness: 'go-v1' } };
const switchedBack = {
  harness: 'go-v1',
  harnessUpgrade: { at: '2026-12-29T00:00:00.000Z', by: 'u', source: 'user', to: 'legacy' },
};
const setUp = (metadata: object | undefined, agent: object = {}, key = 'agent_a') => {
  useAgentStore.setState({ agentMap: { a: agent } });
  useChatStore.setState({
    topicDataMap: { [key]: { items: metadata ? [{ id: 't', metadata }] : [] } },
    topicDetailMap: {},
  } as never);
};
const choice = (...args: Parameters<typeof setUp>) => {
  setUp(...args);
  return renderHook(() => useTopicEngineChoice({ agentId: 'a', topicId: 't' })).result.current;
};

beforeEach(() => {
  vi.restoreAllMocks();
  topicEngineStates.revalidate('t');
  useUserStore.setState({ preference: { lab: {} } } as never);
  server.serverConfig = { goAgentGatewayUrl: 'https://go.example' };
});

describe('useTopicEngineChoice', () => {
  it('is there for a topic that knows the new engine, whatever its agent is set to', () => {
    expect(choice({ harness: 'go-v1' })).toBe('go-v1');
    expect(choice(switchedBack)).toBe('legacy');
    expect(choice({})).toBeUndefined();
    expect(choice({}, onGo)).toBe('legacy');
  });

  it('is not there for a topic the rollout brought, unless the choice is offered', () => {
    const harnessUpgrade = {
      at: '2026-12-29T00:00:00.000Z',
      by: 'existing-topics',
      source: 'rollout',
      to: 'go-v1',
    };
    expect(choice({ harness: 'go-v1', harnessUpgrade })).toBeUndefined();
    expect(choice({ harness: 'go-v1', harnessUpgrade }, onGo)).toBe('go-v1');
  });

  it.each([
    ['the topic is not loaded', undefined, onGo, undefined],
    ['a group is open', {}, onGo, 'group_g'],
    [
      'the agent is an external one',
      { harness: 'go-v1' },
      { ...onGo, agencyConfig: { heterogeneousProvider: { type: 'codex' } } },
      undefined,
    ],
  ])('is not there when %s', (_name, metadata, agent, key) => {
    expect(choice(metadata, agent, key)).toBeUndefined();
  });

  it('is not there for a guest', () => {
    setUp({ harness: 'go-v1' });
    useChatStore.setState({
      topicDataMap: {
        agent_a: {
          items: [{ channelRun: { forGuest: true }, id: 't', metadata: { harness: 'go-v1' } }],
        },
      },
    } as never);
    const { result } = renderHook(() => useTopicEngineChoice({ agentId: 'a', topicId: 't' }));
    expect(result.current).toBeUndefined();
  });
});

describe('useTopicEngine', () => {
  const state = {
    engine: 'go-v1' as const,
    nextEngine: 'go-v1' as const,
    paused: false,
    topicId: 't',
    waitingFor: [] as string[],
  };
  const open = (isOpen = false) =>
    renderHook(() => useTopicEngine({ agentId: 'a', isOpen, topicId: 't' })).result;

  it('says that the next round uses the previous engine while the new one is paused', async () => {
    vi.spyOn(topicService, 'getTopicHarness').mockResolvedValue({ ...state, paused: true });
    setUp({ harness: 'go-v1' });
    const engine = open();
    await waitFor(() => expect(engine.current?.kept).toBe('paused'));
    expect(engine.current).toMatchObject({ choice: 'go-v1', engine: 'legacy' });
  });

  it('asks nothing for a server without that engine', () => {
    const read = vi.spyOn(topicService, 'getTopicHarness');
    server.serverConfig = {};
    setUp({ harness: 'go-v1' });
    expect(open(true).current).toMatchObject({ engine: 'legacy', kept: 'not_deployed' });
    expect(read).not.toHaveBeenCalled();
  });

  it('names the rounds a topic waits for once somebody looks', async () => {
    const read = vi
      .spyOn(topicService, 'getTopicHarness')
      .mockResolvedValue({ ...state, nextEngine: 'legacy', waitingFor: ['op'] });
    setUp(switchedBack);
    expect(open().current).toMatchObject({ engine: 'legacy', waitingFor: [] });
    expect(read).not.toHaveBeenCalled();
    const engine = open(true);
    await waitFor(() => expect(engine.current?.waitingFor).toEqual(['op']));
  });
});

describe('topicEngineNote', () => {
  const engine = { choice: 'go-v1', engine: 'go-v1', waitingFor: [] as string[] } as const;
  it.each([
    [undefined, {}],
    [{ canStop: true, text: 'engine.waitingForPrevious' }, { waitingFor: ['op'] }],
    [
      { canStop: true, text: 'engine.waitingForNew' },
      { choice: 'legacy' as const, engine: 'legacy' as const, waitingFor: ['op'] },
    ],
    // Stopping the round would not bring the engine back.
    [
      { canStop: false, text: 'engine.paused' },
      { engine: 'legacy' as const, kept: 'paused' as const, waitingFor: ['op'] },
    ],
    [
      { canStop: false, text: 'engine.notDeployed' },
      { engine: 'legacy' as const, kept: 'not_deployed' as const },
    ],
  ])('is %j', (note, state) => {
    expect(topicEngineNote({ ...engine, ...state })).toEqual(note);
  });
});
