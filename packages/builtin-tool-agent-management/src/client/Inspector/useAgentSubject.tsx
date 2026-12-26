'use client';

import type { ReactNode } from 'react';

import AgentAvatar from '@/components/AgentAvatar';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

interface AgentIdentity {
  avatar?: string | null;
  backgroundColor?: string | null;
  title?: string | null;
}

/**
 * The agent a call acts on, as the row's subject: avatar and name. An agent we
 * cannot name yields nothing, because its raw `agt_…` id says nothing to a reader.
 */
export const useAgentSubject = (
  agentId?: string,
  known?: AgentIdentity | null,
): { subject?: string; subjectIcon?: ReactNode } => {
  const stored = useAgentStore((s) =>
    agentId ? agentSelectors.getAgentMetaById(agentId)(s) : undefined,
  );
  const identity: AgentIdentity | undefined = known?.title ? known : stored;
  if (!identity?.title) return {};

  return {
    subject: identity.title,
    subjectIcon: (
      <AgentAvatar
        agentId={agentId}
        avatar={identity.avatar ?? undefined}
        background={identity.backgroundColor ?? undefined}
        shape={'square'}
        size={16}
        title={identity.title}
      />
    ),
  };
};
