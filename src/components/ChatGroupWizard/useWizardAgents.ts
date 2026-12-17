import { useMemo } from 'react';

import { useAddableGroupMembers } from '@/features/AddAgentMemberModal/useAddableGroupMembers';

/** A new group has no members yet, so every addable agent is offered. */
const NO_EXISTING_MEMBERS: string[] = [];

/**
 * Agents the create group wizard offers: the sidebar agent list, as in the Add
 * member picker, and the ones matching the search term.
 */
export const useWizardAgents = (searchTerm: string) => {
  const { availableAgents } = useAddableGroupMembers(NO_EXISTING_MEMBERS);

  const filteredAgents = useMemo(() => {
    const searchLower = searchTerm.trim().toLowerCase();
    if (!searchLower) return availableAgents;

    return availableAgents.filter((agent) =>
      [agent.name, agent.title, agent.description].some((field) =>
        field?.toLowerCase().includes(searchLower),
      ),
    );
  }, [availableAgents, searchTerm]);

  return { availableAgents, filteredAgents };
};
