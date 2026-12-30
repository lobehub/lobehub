import isEqual from 'fast-deep-equal';
import { useMemo } from 'react';

import type { AgentOwnedSkillListItem } from '@/services/skill';
import { agentOwnedSkillSelectors, useAgentOwnedSkillStore } from '@/store/agentOwnedSkill';
import { useToolStore } from '@/store/tool';
import { agentDocumentSkillsSelectors } from '@/store/tool/selectors';
import type { AgentDocumentSkillItem } from '@/store/tool/slices/agentDocumentSkills/initialState';

/** One of the agent's own skills, from the registry or a legacy document bundle. */
export interface AgentSkillChoice {
  description?: string;
  /** `agent-skills:<name>`, what the composer chip and the runtime resolve. */
  identifier: string;
  label: string;
}

/**
 * One entry per `agent-skills:<name>` identifier: a registry skill shadows a
 * legacy document skill of the same name, as it does at runtime.
 */
export const mergeAgentSkillChoices = (
  owned: AgentOwnedSkillListItem[] | undefined,
  legacy: AgentDocumentSkillItem[] | undefined,
): AgentSkillChoice[] => {
  const ownedChoices: AgentSkillChoice[] = (owned ?? []).map((skill) => ({
    description: skill.description || undefined,
    identifier: skill.identifier,
    label: skill.name,
  }));
  const ownedIdentifiers = new Set(ownedChoices.map((skill) => skill.identifier));
  const legacyChoices: AgentSkillChoice[] = (legacy ?? [])
    .filter((skill) => !ownedIdentifiers.has(skill.identifier))
    .map((skill) => ({
      description: skill.description ?? undefined,
      identifier: skill.identifier,
      label: skill.title || skill.name,
    }));
  return [...ownedChoices, ...legacyChoices];
};

/**
 * The agent's own skills as the `/` and `@` menus offer them, read from the
 * stores. The caller keeps both lists synced (`useFetchSkillList` and
 * `useFetchAgentDocumentSkills`), so this hook never fetches.
 */
export const useAgentSkillChoices = (agentId: string | undefined): AgentSkillChoice[] => {
  const agentDocumentSkills = useToolStore(
    agentDocumentSkillsSelectors.getAgentDocumentSkills(agentId),
    isEqual,
  );
  const agentOwnedSkills = useAgentOwnedSkillStore(
    agentOwnedSkillSelectors.getSkillList(agentId),
    isEqual,
  );

  return useMemo(
    () => mergeAgentSkillChoices(agentOwnedSkills, agentDocumentSkills),
    [agentOwnedSkills, agentDocumentSkills],
  );
};
