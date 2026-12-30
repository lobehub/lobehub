import { describe, expect, it } from 'vitest';

import { cases } from './cases.json';
import {
  agentHarnessMode,
  type AgentHarnessSetting,
  chooseTopicHarness,
  type TopicHarnessFacts,
} from './index';

describe('chooseTopicHarness', () => {
  it.each(cases)('$note', ({ agent, by, harness, topic }) => {
    expect(
      chooseTopicHarness(agent as AgentHarnessSetting | null, topic as TopicHarnessFacts),
    ).toMatchObject({ by, harness });
  });

  it('takes the creation time as the server and as a client have it', () => {
    const agent: AgentHarnessSetting = {
      allTopicsHarnessChange: { at: '2026-12-29T05:00:00.000Z', to: 'legacy' },
      newTopicHarness: 'go-v1',
    };
    const metadata = { harness: 'go-v1' as const };
    const createdAt = new Date('2026-12-29T06:00:00.000Z');
    for (const at of [createdAt, createdAt.getTime(), createdAt.toISOString()])
      expect(chooseTopicHarness(agent, { createdAt: at, metadata }).harness).toBe('go-v1');
  });
});

describe('agentHarnessMode', () => {
  it('names the three options', () => {
    expect(agentHarnessMode({ harnessForAllTopics: true, newTopicHarness: 'legacy' })).toBe(
      'always-old',
    );
    expect(agentHarnessMode({ newTopicHarness: 'go-v1' })).toBe('new-topics');
    expect(agentHarnessMode({ harnessForAllTopics: true, newTopicHarness: 'go-v1' })).toBe(
      'always-new',
    );
  });

  it('tells an agent nobody chose for from one that is kept on the previous engine', () => {
    for (const never of [undefined, null, {}, { harnessForAllTopics: true }])
      expect(agentHarnessMode(never)).toBeUndefined();
    const change = { at: '2026-12-29T05:00:00.000Z', by: 'user_1', source: 'user' as const };
    for (const chosen of [
      { newTopicHarness: 'legacy' as const },
      { newTopicHarnessChange: change },
      { allTopicsHarnessChange: { to: 'legacy' as const } },
    ])
      expect(agentHarnessMode(chosen)).toBe('always-old');
  });
});
