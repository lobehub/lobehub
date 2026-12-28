import { TRPCClientError } from '@trpc/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentSkillService } from '@/services/skill';

import { fetchEntityPreview } from './fetchEntityPreview';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fetchEntityPreview — skill', () => {
  beforeEach(() => {
    vi.spyOn(agentSkillService, 'getById').mockResolvedValue(undefined);
  });

  it('finds the owner by the skill id, then titles the skill by its readable name', async () => {
    vi.spyOn(agentSkillService, 'locateAgentOwned').mockResolvedValue({
      agentId: 'agt_1',
      id: 'skl_1',
      name: 'daily-tick',
    });
    const getAgentOwned = vi.spyOn(agentSkillService, 'getAgentOwned').mockResolvedValue({
      description: 'Scan markers every day',
      name: 'daily-tick',
      title: 'Daily tick',
    } as never);

    await expect(fetchEntityPreview({ id: 'skl_1', type: 'skill' })).resolves.toEqual({
      description: 'Scan markers every day',
      title: 'Daily tick',
    });
    expect(getAgentOwned).toHaveBeenCalledWith({ agentId: 'agt_1', id: 'skl_1' });
  });

  it('titles a library skill, which no agent owns, by the heading of its SKILL.md', async () => {
    const locateAgentOwned = vi.spyOn(agentSkillService, 'locateAgentOwned');
    vi.spyOn(agentSkillService, 'getById').mockResolvedValue({
      content: '\n# Weekly report\n\nSteps',
      description: 'Write the weekly report',
      id: 'skl_1',
      name: 'weekly-report',
    } as never);

    await expect(fetchEntityPreview({ id: 'skl_1', type: 'skill' })).resolves.toEqual({
      description: 'Write the weekly report',
      title: 'Weekly report',
    });
    expect(locateAgentOwned).not.toHaveBeenCalled();
  });

  it('answers null for a skill neither an agent nor the library has', async () => {
    vi.spyOn(agentSkillService, 'locateAgentOwned').mockRejectedValue(
      Object.assign(new TRPCClientError('gone'), { data: { code: 'NOT_FOUND' } }),
    );

    await expect(fetchEntityPreview({ id: 'skl_1', type: 'skill' })).resolves.toBeNull();
  });
});
