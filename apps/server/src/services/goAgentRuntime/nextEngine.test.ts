import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isAgentRuntimeOpenForNewTopics,
  isAgentRuntimeSwitchUnreadable,
} from '@/business/server/agent-run/agentRuntimeAccess';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { engineJudge } from './nextEngine';

vi.mock('@/business/server/agent-run/agentRuntimeAccess', () => ({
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

  it('is no matter of the switch without a deployment', async () => {
    vi.unstubAllEnvs();
    expect((await engineJudge(alwaysNew))(onGo)).toMatchObject({
      engine: 'legacy',
      kept: 'not_deployed',
    });
  });
});
