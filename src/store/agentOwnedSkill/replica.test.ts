/**
 * @vitest-environment happy-dom
 *
 * The skill page paints from the persisted copy: its content and the sidebar
 * list are in the store before the page mounts, and a skill that left the agent
 * leaves nothing behind to paint.
 */
import { randomUUID } from 'node:crypto';

import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheScope } from '@/libs/replica';
import { agentSkillService } from '@/services/skill';

import { agentOwnedSkillActions } from './action';
import { initialState } from './initialState';
import { agentOwnedSkillDetailResource, agentOwnedSkillListResource } from './projection';
import { agentOwnedSkillSelectors } from './selectors';
import { useAgentOwnedSkillStore } from './store';

vi.mock('@/store/tool', () => ({
  getToolStoreState: () => ({ refreshAgentSkills: vi.fn() }),
}));

const PARAMS = { agentId: 'agent-1', skillId: 'skill-1' };
const DETAIL_KEY = agentOwnedSkillDetailResource.storageKey(PARAMS);
const LIST_KEY = agentOwnedSkillListResource.storageKey(PARAMS.agentId);
const skill = {
  files: [],
  id: 'skill-1',
  name: 'weekly-report',
  skillMd: '# Report',
  versions: [],
};

const detail = () =>
  agentOwnedSkillSelectors.getSkillDetail(PARAMS)(useAgentOwnedSkillStore.getState());
const list = () =>
  agentOwnedSkillSelectors.getSkillList(PARAMS.agentId)(useAgentOwnedSkillStore.getState());

describe('agent-owned skill replicas', () => {
  let scope = '';
  const storedDetail = async () =>
    (await agentOwnedSkillDetailResource.storage!.get({ queryKey: DETAIL_KEY, scope }))?.data;

  beforeEach(() => {
    scope = `agent-skill-user-${randomUUID()}:personal`;
    vi.spyOn(cacheScope, 'get').mockImplementation(() => scope);
    vi.spyOn(cacheScope, 'canPersist').mockReturnValue(true);
    useAgentOwnedSkillStore.setState({ ...initialState });
  });

  afterEach(async () => {
    await agentOwnedSkillDetailResource.storage!.remove({ queryKey: DETAIL_KEY, scope });
    await agentOwnedSkillListResource.storage!.remove({ queryKey: LIST_KEY, scope });
    vi.restoreAllMocks();
  });

  it('seeds a skill opened before, and its list, without asking the server', async () => {
    await agentOwnedSkillDetailResource.storage!.set(
      { queryKey: DETAIL_KEY, scope },
      { data: skill as never, updatedAt: 1 },
    );
    await agentOwnedSkillListResource.storage!.set(
      { queryKey: LIST_KEY, scope },
      { data: [skill] as never, updatedAt: 1 },
    );
    const get = vi.spyOn(agentSkillService, 'getAgentOwned');

    await agentOwnedSkillActions.preHydrateSkillPage(PARAMS);

    expect(detail()?.skillMd).toBe('# Report');
    expect(list()).toHaveLength(1);
    expect(get).not.toHaveBeenCalled();
  });

  it('prefetches a skill once and keeps it for the next cold start', async () => {
    const get = vi.spyOn(agentSkillService, 'getAgentOwned').mockResolvedValue(skill as never);

    await act(() => agentOwnedSkillActions.prefetchSkillDetail(PARAMS));
    await act(() => agentOwnedSkillActions.prefetchSkillDetail(PARAMS));

    expect(detail()?.skillMd).toBe('# Report');
    expect(get).toHaveBeenCalledTimes(1);
    await waitFor(async () => expect(await storedDetail()).toMatchObject({ id: 'skill-1' }));
  });

  it('stays silent when a prefetch fails', async () => {
    vi.spyOn(agentSkillService, 'getAgentOwned').mockRejectedValue(new Error('offline'));

    await expect(agentOwnedSkillActions.prefetchSkillDetail(PARAMS)).resolves.toBeUndefined();

    expect(detail()).toBeUndefined();
  });

  it('forgets a deleted skill, in memory and in storage', async () => {
    vi.spyOn(agentSkillService, 'getAgentOwned').mockResolvedValue(skill as never);
    vi.spyOn(agentSkillService, 'deleteAgentOwned').mockResolvedValue({ success: true });
    vi.spyOn(agentSkillService, 'listAgentOwned').mockResolvedValue([]);
    await act(() => agentOwnedSkillActions.prefetchSkillDetail(PARAMS));
    await waitFor(async () => expect(await storedDetail()).toBeDefined());

    await act(() => agentOwnedSkillActions.deleteSkill(PARAMS));

    expect(detail()).toBeUndefined();
    await waitFor(async () => expect(await storedDetail()).toBeUndefined());
  });
});
