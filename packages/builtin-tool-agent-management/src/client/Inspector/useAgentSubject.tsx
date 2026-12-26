'use client';

import type { ReactNode } from 'react';

import AgentAvatar from '@/components/AgentAvatar';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

import { type AgentIdentity, resolveAgentIdentity } from './agentIdentity';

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
  const identity = resolveAgentIdentity(known, stored);
  if (!identity) return {};

  return {
    subject: identity.label,
    subjectIcon: (
      <AgentAvatar
        agentId={agentId}
        avatar={identity.avatar ?? undefined}
        background={identity.backgroundColor ?? undefined}
        shape={'square'}
        size={16}
        title={identity.label}
      />
    ),
  };
};
