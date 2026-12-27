import { TRPCClientError } from '@trpc/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { agentSkillService } from '@/services/skill';

import { fetchEntityPreview } from './fetchEntityPreview';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fetchEntityPreview — skill', () => {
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

  it('answers null for a skill no agent owns any more', async () => {
    vi.spyOn(agentSkillService, 'locateAgentOwned').mockRejectedValue(
      Object.assign(new TRPCClientError('gone'), { data: { code: 'NOT_FOUND' } }),
    );

    await expect(fetchEntityPreview({ id: 'skl_1', type: 'skill' })).resolves.toBeNull();
  });
});
