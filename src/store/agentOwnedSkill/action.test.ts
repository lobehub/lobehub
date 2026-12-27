/**
 * @vitest-environment happy-dom
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { createElement, Fragment, useEffect } from 'react';
import { useSWRConfig } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setScopedMutate } from '@/libs/swr/mutate';
import { agentSkillService } from '@/services/skill';

import { agentOwnedSkillActions } from './action';
import { initialState } from './initialState';
import { agentOwnedSkillSelectors } from './selectors';
import { useAgentOwnedSkillStore } from './store';

const refreshAgentSkills = vi.hoisted(() => vi.fn());

vi.mock('@/store/tool', () => ({
  getToolStoreState: () => ({ refreshAgentSkills }),
}));

const refreshAgentConfig = vi.hoisted(() => vi.fn());

vi.mock('@/store/agent', () => ({
  getAgentStoreState: () => ({ internal_refreshAgentConfig: refreshAgentConfig }),
}));

const AGENT_ID = 'agent-1';
const skill = {
  description: 'Builds the weekly report',
  files: [],
  id: 'skill-1',
  identifier: 'agent-skills:weekly-report',
  latestVersion: 3,
  name: 'weekly-report',
  updatedAt: new Date(),
};

const MutateBridge = () => {
  const { mutate } = useSWRConfig();
  useEffect(() => setScopedMutate(mutate), [mutate]);
  return null;
};

const wrapper = ({ children }: PropsWithChildren) =>
  createElement(Fragment, null, createElement(MutateBridge), children);

beforeEach(() => {
  vi.restoreAllMocks();
  refreshAgentSkills.mockReset();
  refreshAgentSkills.mockResolvedValue(undefined);
  refreshAgentConfig.mockReset();
  useAgentOwnedSkillStore.setState(initialState, true);
});

describe('agentOwnedSkillActions.promoteSkill', () => {
  it('drops the skill from the agent list and refreshes the library', async () => {
    const promote = vi
      .spyOn(agentSkillService, 'promoteAgentOwned')
      .mockResolvedValue({ id: skill.id, identifier: skill.identifier, name: skill.name });
    vi.spyOn(agentSkillService, 'listAgentOwned').mockResolvedValue([]);

    await act(() =>
      agentOwnedSkillActions.promoteSkill({
        agentId: AGENT_ID,
        skillId: skill.id,
        visibility: 'public',
      }),
    );

    expect(promote).toHaveBeenCalledWith({ agentId: AGENT_ID, id: skill.id, visibility: 'public' });
    expect(refreshAgentSkills).toHaveBeenCalled();
    expect(
      agentOwnedSkillSelectors.getSkillList(AGENT_ID)(useAgentOwnedSkillStore.getState()),
    ).toEqual([]);
    expect(agentOwnedSkillSelectors.isPromoting(skill.id)(useAgentOwnedSkillStore.getState())).toBe(
      false,
    );
  });

  it('rethrows a failed promotion and clears the pending flag', async () => {
    vi.spyOn(agentSkillService, 'promoteAgentOwned').mockRejectedValue(new Error('conflict'));
    const list = vi.spyOn(agentSkillService, 'listAgentOwned');

    await expect(
      agentOwnedSkillActions.promoteSkill({
        agentId: AGENT_ID,
        skillId: skill.id,
        visibility: 'private',
      }),
    ).rejects.toThrow('conflict');

    expect(list).not.toHaveBeenCalled();
    expect(refreshAgentSkills).not.toHaveBeenCalled();
    expect(useAgentOwnedSkillStore.getState().promotingSkillIds).toEqual([]);
  });
});

describe('agentOwnedSkillActions.moveSkillToAgent', () => {
  const params = { agentId: AGENT_ID, skillId: skill.id };

  it('shows the skill on the agent and re-reads the library and the agent config', async () => {
    const move = vi
      .spyOn(agentSkillService, 'moveToAgentOwned')
      .mockResolvedValue({ id: skill.id, identifier: skill.identifier, name: skill.name });
    vi.spyOn(agentSkillService, 'listAgentOwned').mockResolvedValue([skill] as never);

    await act(() => agentOwnedSkillActions.moveSkillToAgent(params));

    expect(move).toHaveBeenCalledWith({ agentId: AGENT_ID, id: skill.id });
    expect(refreshAgentSkills).toHaveBeenCalled();
    expect(refreshAgentConfig).toHaveBeenCalledWith(AGENT_ID);
    expect(
      agentOwnedSkillSelectors.getSkillList(AGENT_ID)(useAgentOwnedSkillStore.getState()),
    ).toEqual([skill]);
  });

  it('rethrows a refusal and refreshes nothing', async () => {
    vi.spyOn(agentSkillService, 'moveToAgentOwned').mockRejectedValue(new Error('in use'));

    await expect(agentOwnedSkillActions.moveSkillToAgent(params)).rejects.toThrow('in use');
    expect(refreshAgentSkills).not.toHaveBeenCalled();
    expect(refreshAgentConfig).not.toHaveBeenCalled();
  });
});

describe('agentOwnedSkillActions.syncSkillChange', () => {
  it('fetches the agent list fresh after a change made elsewhere', async () => {
    const list = vi.spyOn(agentSkillService, 'listAgentOwned').mockResolvedValue([skill] as never);

    await act(() => agentOwnedSkillActions.syncSkillChange(AGENT_ID, skill.id));

    expect(list).toHaveBeenCalledWith(AGENT_ID);
    expect(
      agentOwnedSkillSelectors.getSkillList(AGENT_ID)(useAgentOwnedSkillStore.getState()),
    ).toEqual([skill]);
  });

  it.each([skill.id, undefined])('re-reads the detail on screen (skill id: %s)', async (id) => {
    const detail = vi.spyOn(agentSkillService, 'getAgentOwned');
    detail.mockResolvedValue({ ...skill, skillMd: 'v1' } as never);
    vi.spyOn(agentSkillService, 'listAgentOwned').mockResolvedValue([skill] as never);
    const params = { agentId: AGENT_ID, skillId: skill.id };
    const readSkillMd = () =>
      agentOwnedSkillSelectors.getSkillDetail(params)(useAgentOwnedSkillStore.getState())?.skillMd;

    renderHook(() => agentOwnedSkillActions.useFetchSkillDetail(params), { wrapper });
    await waitFor(() => expect(readSkillMd()).toBe('v1'));

    detail.mockResolvedValue({ ...skill, skillMd: 'v2' } as never);
    await act(() => agentOwnedSkillActions.syncSkillChange(AGENT_ID, id));

    await waitFor(() => expect(readSkillMd()).toBe('v2'));
  });
});

describe('agentOwnedSkillActions.deleteSkill', () => {
  it('deletes the skill and drops it from the agent list', async () => {
    const remove = vi
      .spyOn(agentSkillService, 'deleteAgentOwned')
      .mockResolvedValue({ success: true });
    vi.spyOn(agentSkillService, 'listAgentOwned').mockResolvedValue([]);

    await act(() => agentOwnedSkillActions.deleteSkill({ agentId: AGENT_ID, skillId: skill.id }));

    expect(remove).toHaveBeenCalledWith({ agentId: AGENT_ID, id: skill.id });
    expect(
      agentOwnedSkillSelectors.getSkillList(AGENT_ID)(useAgentOwnedSkillStore.getState()),
    ).toEqual([]);
  });

  it('rethrows a failed delete without refetching', async () => {
    vi.spyOn(agentSkillService, 'deleteAgentOwned').mockRejectedValue(new Error('forbidden'));
    const list = vi.spyOn(agentSkillService, 'listAgentOwned');

    await expect(
      agentOwnedSkillActions.deleteSkill({ agentId: AGENT_ID, skillId: skill.id }),
    ).rejects.toThrow('forbidden');
    expect(list).not.toHaveBeenCalled();
  });
});
