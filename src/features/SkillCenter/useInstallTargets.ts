import type { LocalSkillAgentId } from '@lobechat/heterogeneous-agents/localSkillAgents';
import type { SkillListItem } from '@lobechat/types';
import { useLocalStorageState } from 'ahooks';
import { useState } from 'react';
import { useSearchParams } from 'react-router';

import { useElectronStore } from '@/store/electron';
import { skillSyncSelectors } from '@/store/electron/selectors';

import { useSkillSyncActions } from '../SkillSync/useSkillSync';
import { TARGET_PARAM } from './paths';
import { notOnThisComputer, plannedAccess } from './skillCards';
import { useAssistants, useSwitchAssistant } from './useAssistants';

const STORAGE_KEY = 'LOBE_SKILL_INSTALL_TARGETS';

interface Targets {
  agents: LocalSkillAgentId[];
  assistantIds: string[];
}

const flip = <T extends string>(items: readonly T[], item: T, on: boolean): T[] => {
  const others = items.filter((other) => other !== item);
  return on ? [...others, item] : others;
};

/**
 * Who the next skill goes to. The last answer is kept, since people install for the same
 * agents again; opened from one agent's page, it is that agent alone.
 */
export const useInstallTargets = (localAgents: LocalSkillAgentId[]) => {
  const assistants = useAssistants().filter(({ mine }) => mine);
  const [params] = useSearchParams();
  const [askedFor] = useState(() => params.get(TARGET_PARAM));
  const [saved, setSaved] = useLocalStorageState<Targets>(STORAGE_KEY);
  const [picked, setPicked] = useState<Targets>();
  const { switchAgents } = useSkillSyncActions();
  const switchAssistant = useSwitchAssistant();

  const asked: Targets | undefined = askedFor
    ? {
        agents: localAgents.filter((id) => id === askedFor),
        assistantIds: assistants.filter(({ id }) => id === askedFor).map(({ id }) => id),
      }
    : undefined;
  const current = picked ?? asked ?? saved ?? { agents: localAgents, assistantIds: [] };
  // An agent that was uninstalled, or an assistant that was deleted, may still be in there.
  const agents = plannedAccess(
    localAgents,
    localAgents.filter((id) => current.agents.includes(id)),
  );
  const assistantIds = assistants
    .filter(({ id }) => current.assistantIds.includes(id))
    .map(({ id }) => id);

  const change = (next: Targets) => {
    setPicked(next);
    if (!asked) setSaved(next);
  };

  return {
    agents,
    assistantIds,
    assistants,
    count: agents.filter(({ on }) => on).length + assistantIds.length,
    /**
     * Turns freshly installed skills on for everyone picked. With no agent of this computer
     * among them that is said too, or the automatic sync would bring the new ones here.
     */
    give: async (skills: Pick<SkillListItem, 'id' | 'identifier' | 'name'>[]): Promise<boolean> => {
      if (skills.length === 0) return true;
      // The locked ones read another agent's folder, so they have it as soon as that one does.
      const chosen = agents.filter(({ lockedBy, on }) => on && !lockedBy).map(({ id }) => id);
      const ids = skills.map(({ id }) => id);
      const added = notOnThisComputer(
        skills,
        skillSyncSelectors.snapshot(useElectronStore.getState()),
      ).map(({ id }) => id);
      const results = [
        chosen.length > 0
          ? await switchAgents({ agents: chosen, on: true, skills: ids })
          : localAgents.length === 0 ||
            added.length === 0 ||
            (await switchAgents({ agents: localAgents, on: false, skills: added })),
      ];
      for (const { identifier } of skills)
        for (const id of assistantIds) results.push(await switchAssistant(identifier, id, true));
      return results.every(Boolean);
    },
    setAssistant: (id: string, on: boolean) =>
      change({ ...current, assistantIds: flip(current.assistantIds, id, on) }),
    setLocalAgent: (id: LocalSkillAgentId, on: boolean) =>
      change({ ...current, agents: flip(current.agents, id, on) }),
  };
};

export type InstallTargets = ReturnType<typeof useInstallTargets>;
