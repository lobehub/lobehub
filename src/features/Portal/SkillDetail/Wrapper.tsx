'use client';

import type { PropsWithChildren } from 'react';

import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';

import { PortalSkillContext } from './context';
import { usePortalSkillState } from './usePortalSkillState';

interface SkillProviderProps extends PropsWithChildren {
  agentId?: string;
  skillId: string;
}

const SkillProvider = ({ agentId, children, skillId }: SkillProviderProps) => (
  <PortalSkillContext value={usePortalSkillState(skillId, agentId)}>{children}</PortalSkillContext>
);

/** Finds where the skill lives once for the header and the body, which also share the history toggle. */
const Wrapper = ({ children }: PropsWithChildren) => {
  const view = useChatStore(chatPortalSelectors.skillDetailView);

  if (!view) return null;

  // Keyed by skill, so another skill opens on its content, not the last one's history.
  return (
    <SkillProvider agentId={view.agentId} key={view.skillId} skillId={view.skillId}>
      {children}
    </SkillProvider>
  );
};

export default Wrapper;
