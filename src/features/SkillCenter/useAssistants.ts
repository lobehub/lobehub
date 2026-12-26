import { agentDisplayName, type AgentPluginEntry, getPluginMode } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useMyAgentCandidates } from '@/features/Marketplace/Skills/useSkillAgents';
import { mutate, useClientDataSWR } from '@/libs/swr';
import { agentService } from '@/services/agent';
import { agentSkillService } from '@/services/skill';
import { useAgentStore } from '@/store/agent';
import { ALL_AGENT_OWNED_SKILLS_SWR_KEY } from '@/store/agentOwnedSkill';

import type { AssistantModes } from './skillCards';

const ASSISTANT_MODES_SWR_KEY = 'skill-center-assistant-modes';

export type OwnSkill = Awaited<ReturnType<typeof agentSkillService.listAllAgentOwned>>[number];

export interface Assistant {
  avatar?: string;
  backgroundColor?: string;
  id: string;
  /** Mine: its skills are mine to switch. Another member's shows what it wrote, nothing more. */
  mine: boolean;
  name: string;
}

const pinnedIn = (plugins: AgentPluginEntry[]) =>
  plugins
    .map((entry) => (typeof entry === 'string' ? entry : entry.identifier))
    .filter((identifier) => getPluginMode(plugins, identifier) === 'pinned');

const fetchModes = async (): Promise<AssistantModes> => {
  const rows = await agentService.getAllPluginModes();
  return Object.fromEntries(
    rows.map(({ agentId, modes }) => [
      agentId,
      Object.keys(modes).filter((identifier) => modes[identifier] === 'pinned'),
    ]),
  );
};

/** Which skills each of my assistants has on, by identifier. */
export const useAssistantModes = () =>
  useClientDataSWR(ASSISTANT_MODES_SWR_KEY, fetchModes, { dedupingInterval: 2000 }).data;

/** After the server changed what an assistant has on by itself. */
export const refreshAssistantModes = () => mutate(ASSISTANT_MODES_SWR_KEY);

/** Every assistant's own skills that I can see. */
export const useOwnSkills = () =>
  useClientDataSWR(
    ALL_AGENT_OWNED_SKILLS_SWR_KEY,
    () => agentSkillService.listAllAgentOwned(),
    // The sidebar and the page both read it.
    { dedupingInterval: 2000 },
  );

/** My assistants, and the other members' that have skills of their own to look at. */
export const useAssistants = (): Assistant[] => {
  const { t } = useTranslation(['chat', 'common']);
  const candidates = useMyAgentCandidates(true);
  const { data: own } = useOwnSkills();

  return useMemo(() => {
    const assistants = new Map<string, Assistant>();
    for (const agent of candidates)
      assistants.set(agent.id, {
        avatar: typeof agent.avatar === 'string' ? agent.avatar : undefined,
        backgroundColor: agent.backgroundColor || undefined,
        id: agent.id,
        mine: true,
        name: agentDisplayName(agent, t('defaultSession', { ns: 'common' })),
      });
    for (const skill of own ?? []) {
      if (assistants.has(skill.agentId)) continue;
      assistants.set(skill.agentId, {
        avatar: skill.agentAvatar || undefined,
        backgroundColor: skill.agentBackgroundColor || undefined,
        id: skill.agentId,
        mine: false,
        name: skill.agentName || skill.agentTitle || t('untitledAgent'),
      });
    }
    return [...assistants.values()];
  }, [candidates, own, t]);
};

/** Switches a library skill for one assistant; the switch answers at once. */
export const useSwitchAssistant = () => {
  const { t } = useTranslation('setting');

  return useCallback(
    async (identifier: string, assistantId: string, on: boolean): Promise<boolean> => {
      const settle = (identifiers: (current: readonly string[]) => string[]) =>
        mutate<AssistantModes>(
          ASSISTANT_MODES_SWR_KEY,
          (current = {}) => ({
            ...current,
            [assistantId]: identifiers(current[assistantId] ?? []),
          }),
          { revalidate: false },
        );
      await settle((current) => {
        const others = current.filter((item) => item !== identifier);
        return on ? [...others, identifier] : others;
      });
      try {
        const rows = await agentService.setPluginMode({
          agentIds: [assistantId],
          identifier,
          // A library skill nobody turned on is off, so off leaves no entry behind.
          mode: on ? 'pinned' : 'auto',
        });
        if (rows.length === 0) throw new Error(t('market.skills.agents.failed'));
        const { agentMap, internal_dispatchAgentMap } = useAgentStore.getState();
        for (const { id, plugins } of rows) {
          await settle(() => pinnedIn(plugins));
          // Chat input and settings read `plugins` from the loaded config.
          if (agentMap[id]) internal_dispatchAgentMap(id, { plugins: plugins as string[] });
        }
        return true;
      } catch (error) {
        console.error('[Skills] Failed to switch a skill for an assistant', error);
        toast.error(t('market.skills.agents.failed'));
        void mutate(ASSISTANT_MODES_SWR_KEY);
        return false;
      }
    },
    [t],
  );
};
