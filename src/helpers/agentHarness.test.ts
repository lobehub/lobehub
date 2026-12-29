import { afterEach, describe, expect, it, vi } from 'vitest';

import * as agentStore from '@/store/agent';
import * as serverConfigStore from '@/store/serverConfig';

import { knowsGo, runsOnGo, usesGoHarness } from './agentHarness';

const alwaysNew = {
  allTopicsHarnessChange: { at: '2026-12-29T00:00:00.000Z', to: 'go-v1' },
  harnessForAllTopics: true,
  newTopicHarness: 'go-v1',
};
const mock = (goAgentGatewayUrl?: string) => {
  vi.spyOn(serverConfigStore, 'getServerConfigStoreState').mockReturnValue({
    serverConfig: { goAgentGatewayUrl },
  } as ReturnType<typeof serverConfigStore.getServerConfigStoreState>);
  vi.spyOn(agentStore, 'getAgentStoreState').mockReturnValue({
    agentMap: {
      always: { chatConfig: alwaysNew },
      codex: {
        agencyConfig: { heterogeneousProvider: { type: 'codex' } },
        chatConfig: alwaysNew,
      },
      enabled: { chatConfig: { newTopicHarness: 'go-v1' } },
      plain: {},
    },
  } as unknown as ReturnType<typeof agentStore.getAgentStoreState>);
};
const onGo = { metadata: { harness: 'go-v1' as const } };
const switched = (to: 'go-v1' | 'legacy', harness?: 'go-v1' | 'legacy') => ({
  metadata: {
    harness,
    harnessUpgrade: { at: '2026-12-29T12:00:00.000Z', by: 'u', source: 'user' as const, to },
  },
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('usesGoHarness', () => {
  it('starts a new topic of an enabled agent on the new engine', () => {
    mock('https://go.example');
    expect(usesGoHarness({ agentId: 'enabled' }, undefined)).toBe(true);
    expect(usesGoHarness({ agentId: 'plain' }, undefined)).toBe(false);
  });

  it('follows the choice of a topic, not the engine of its last round', () => {
    mock('https://go.example');
    const uses = (topic?: object, agentId = 'plain') =>
      usesGoHarness({ agentId, topicId: 't' }, topic as never);
    expect(uses(onGo)).toBe(true);
    expect(uses(switched('legacy', 'go-v1'))).toBe(false);
    expect(uses(switched('go-v1', 'legacy'))).toBe(true);
    expect(uses({}, 'enabled')).toBe(false);
    expect(uses({}, 'always')).toBe(true);
    // The server corrects a client that has not loaded the topic.
    expect(uses(undefined, 'always')).toBe(false);
  });

  it('leaves groups and external agents to the previous engine', () => {
    mock('https://go.example');
    expect(usesGoHarness({ agentId: 'always', groupId: 'g', topicId: 't' }, {})).toBe(false);
    expect(usesGoHarness({ agentId: 'codex', topicId: 't' }, onGo)).toBe(false);
  });

  // The setting is shown and saved everywhere, so an enabled agent also exists where there is no
  // new engine, and often no gateway at all.
  it('leaves everything to the previous engine where the new one is not deployed', () => {
    mock();
    expect(usesGoHarness({ agentId: 'enabled' }, undefined)).toBe(false);
    expect(usesGoHarness({ agentId: 'always', topicId: 't' }, onGo)).toBe(false);
  });
});

it('remembers what the new engine did in a topic that left it', () => {
  mock('https://go.example');
  expect([onGo, switched('legacy', 'legacy'), {}].map(knowsGo)).toEqual([true, true, false]);
  const running = { metadata: { runningOperation: { engine: 'go-v1' } } } as never;
  expect([runsOnGo(running), runsOnGo(onGo)]).toEqual([true, false]);
  mock();
  expect([knowsGo(onGo), runsOnGo(running)]).toEqual([false, false]);
});
