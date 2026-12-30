import type { AgentHarnessSetting } from '@lobechat/const/harness';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  agentRuntimeRollout,
  isAgentRuntimeOpenForNewTopics,
  isAgentRuntimeSwitchUnreadable,
} from '@/business/server/agent-run/agentRuntimeAccess';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { drawRound, engineJudge } from './nextEngine';

vi.mock('@/business/server/agent-run/agentRuntimeAccess', () => ({
  agentRuntimeRollout: vi.fn(() => ({ 'existing-topics': 0, 'new-topics': 0 })),
  isAgentRuntimeOpenForNewTopics: vi.fn(),
  isAgentRuntimeSwitchUnreadable: vi.fn(),
}));

const change = { at: '2026-12-29T00:00:00.000Z', by: 'u', source: 'user' as const };
const alwaysNew = {
  allTopicsHarnessChange: { ...change, to: 'go-v1' as const },
  harnessForAllTopics: true,
  newTopicHarness: 'go-v1' as const,
};
const old = { agentId: 'agt', metadata: {} };
const onGo = { agentId: 'agt', metadata: { harness: 'go-v1' as const, turnBranch: {} } };

describe('engineJudge', () => {
  useGoDeployment();
  beforeEach(() => {
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(true);
    vi.mocked(isAgentRuntimeSwitchUnreadable).mockReturnValue(false);
    vi.mocked(agentRuntimeRollout).mockReturnValue({ 'existing-topics': 0, 'new-topics': 0 });
  });

  it('takes the setting of the agent beforehand, or with the topic', async () => {
    expect((await engineJudge(alwaysNew))(old).engine).toBe('go-v1');
    const judge = await engineJudge();
    expect(judge(old).engine).toBe('legacy');
    expect(judge(old, { setting: alwaysNew })).toMatchObject({
      choice: { by: 'agent', harness: 'go-v1' },
      engine: 'go-v1',
      round: { change: { at: change.at, by: 'agt', source: 'agent' }, harness: 'go-v1' },
    });
    expect((await engineJudge(alwaysNew))(old, { setting: null }).engine).toBe('legacy');
    expect(isAgentRuntimeOpenForNewTopics).toHaveBeenCalledTimes(3);
  });

  it('takes every topic back while the switch is closed, and keeps what was chosen', async () => {
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
    const judge = await engineJudge(alwaysNew);
    for (const topic of [old, onGo])
      expect(judge(topic)).toEqual({
        choice: expect.objectContaining({ harness: 'go-v1' }),
        engine: 'legacy',
        kept: 'switch_off',
      });
  });

  it('leaves topics where their last round ran while nobody can read the switch', async () => {
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
    vi.mocked(isAgentRuntimeSwitchUnreadable).mockReturnValue(true);
    const judge = await engineJudge(alwaysNew);
    expect(judge(onGo).engine).toBe('go-v1');
    expect(judge(old)).toMatchObject({ engine: 'legacy', kept: 'switch_unreadable' });
    expect(judge(onGo, { threadRanOnGo: false }).engine).toBe('legacy');
    expect(judge(old, { threadRanOnGo: true }).engine).toBe('go-v1');
  });

  it('says nothing about the rollout: only a round that begins draws', async () => {
    vi.mocked(agentRuntimeRollout).mockReturnValue({ 'existing-topics': 100, 'new-topics': 100 });
    expect((await engineJudge())({ ...old, id: 'tpc_a' }).engine).toBe('legacy');
  });

  it('is no matter of the switch without a deployment', async () => {
    vi.unstubAllEnvs();
    expect((await engineJudge(alwaysNew))(onGo)).toMatchObject({
      engine: 'legacy',
      kept: 'not_deployed',
    });
  });
});

describe('drawRound', () => {
  const topic = { ...old, id: 'tpc_a' };
  const share = (percent: number) =>
    vi
      .mocked(agentRuntimeRollout)
      .mockReturnValue({ 'existing-topics': percent, 'new-topics': 100 });
  const draw = (key: string, facts: object = {}, setting?: AgentHarnessSetting) =>
    drawRound({ ...topic, ...facts }, setting, { key });
  useGoDeployment();
  beforeEach(() => {
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(true);
    vi.mocked(isAgentRuntimeSwitchUnreadable).mockReturnValue(false);
    share(50);
  });

  it('draws again with each round, and the same for a round that is repeated', async () => {
    const rounds = Array.from({ length: 200 }, (_, index) => `msg_${index}`);
    const first = await Promise.all(rounds.map((key) => draw(key)));
    expect(await Promise.all(rounds.map((key) => draw(key)))).toEqual(first);
    const hits = first.filter((drawn) => drawn?.hit).length;
    expect(hits).toBeGreaterThan(70);
    expect(hits).toBeLessThan(130);
    expect(first[0]).toMatchObject({ percent: 50 });
  });

  it('draws nothing without a share, and always hits with all of it', async () => {
    share(0);
    expect(await draw('msg')).toBeUndefined();
    share(100);
    for (const key of ['a', 'b', 'c']) expect(await draw(key)).toEqual({ hit: true, percent: 100 });
  });

  it.each([
    ['whose agent was turned off', {}, { newTopicHarness: 'legacy' as const }],
    ['whose agent starts its topics on Go', {}, { newTopicHarness: 'go-v1' as const }],
    ['of a group', { groupId: 'cg' }, undefined],
    ['without an agent', { agentId: null }, undefined],
    [
      'that its user switched back',
      { metadata: { harnessUpgrade: { ...change, to: 'legacy' } } },
      undefined,
    ],
    ['that is on Go', onGo, undefined],
  ])('leaves out a topic %s', async (_, facts, setting) => {
    share(100);
    expect(await draw('msg', facts, setting)).toBeUndefined();
  });

  it('draws nothing while the switch is closed or cannot be read', async () => {
    share(100);
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
    for (const unreadable of [false, true]) {
      vi.mocked(isAgentRuntimeSwitchUnreadable).mockReturnValue(unreadable);
      expect(await draw('msg')).toBeUndefined();
    }
  });
});
