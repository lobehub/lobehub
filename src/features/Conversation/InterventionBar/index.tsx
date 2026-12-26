import { ChatInput } from '@lobehub/editor/react';
import { toast } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useStagedToolArguments } from '@/store/chat/slices/agentRun/stagedToolArguments';
import { useDensity } from '@/styles/density';

import { useConversationResourceAccess } from '../hooks/useConversationResourceAccess';
import { useConversationStore } from '../store';
import {
  canApproveInterventionBatch,
  getInterventionBatch,
  type PendingIntervention,
} from '../store/slices/data/pendingInterventions';
import InterventionContent from './InterventionContent';
import InterventionTabBar from './InterventionTabBar';
import { styles } from './style';

interface InterventionBarProps {
  interventions: PendingIntervention[];
}

const InterventionBar = memo<InterventionBarProps>(({ interventions }) => {
  const [activeId, setActiveId] = useState<string | null>(null);
  const { compact } = useDensity();
  const [actionsPortalTarget, setActionsPortalTarget] = useState<HTMLDivElement | null>(null);
  const [approveAllLoading, setApproveAllLoading] = useState(false);

  const { t } = useTranslation('chat');
  const approveAllToolCalls = useConversationStore((s) => s.approveAllToolCalls);
  const stagedToolArguments = useStagedToolArguments();
  // Workspace topics are shared: a view-only member can be looking at a
  // teammate's run and must not drive its approvals — same gate the per-card
  // actions apply.
  const { canUseResource } = useConversationResourceAccess();

  // Derive the active index from the stored toolCallId.
  // Falls back to the first intervention when the previously active one is resolved.
  const activeIndex = useMemo(() => {
    if (activeId) {
      const idx = interventions.findIndex((i) => i.toolCallId === activeId);
      if (idx >= 0) return idx;
    }
    return 0;
  }, [interventions, activeId]);

  const handleTabChange = useCallback(
    (index: number) => {
      setActiveId(interventions[index]?.toolCallId ?? null);
    },
    [interventions],
  );

  const activeIntervention = interventions[activeIndex];

  // The active card's own parallel batch. `interventions` spans the whole
  // conversation, so approve-all must never act on the raw list.
  const batch = useMemo(
    () => getInterventionBatch(interventions, activeIntervention),
    [interventions, activeIntervention],
  );

  const handleApproveAll = useCallback(async () => {
    if (approveAllLoading) return;
    setApproveAllLoading(true);
    try {
      await approveAllToolCalls(batch.map((i) => i.toolMessageId));
    } catch (error) {
      console.error('[InterventionBar] approving the batch failed:', error);
      toast.error(t('tool.intervention.submitFailed'));
    } finally {
      setApproveAllLoading(false);
    }
  }, [approveAllLoading, approveAllToolCalls, batch, t]);

  if (!activeIntervention) return null;

  // Tabs still list every pending call so nothing is hidden; only the batch
  // action is scoped to the active turn.
  const hasMultipleCards = interventions.length > 1;
  const canApproveBatch = canApproveInterventionBatch(batch, stagedToolArguments);

  return (
    <ChatInput
      data-pending-hotkey-scope
      className={stylex.props(styles.container).className}
      footer={
        <div
          {...stylex.props(styles.actions, compact && styles.actionsCompact)}
          ref={setActionsPortalTarget}
        />
      }
      // The card's action row — Stop sits beside Submit inside `ApprovalActions`
      // and the whole row portals in here.
      maxHeight={'50vh' as any}
      // The editor body's 64px minimum is sized for the composer this bar
      // replaces. Inherited here, a one-line status leaves ~11px of empty tray
      // below it, which parks that status above the tray's center. Let the tray
      // size to its content: a card taller than the old minimum is unaffected.
      minHeight={0}
      resize={false}
    >
      {hasMultipleCards && (
        <InterventionTabBar
          activeIndex={activeIndex}
          interventions={interventions}
          approveAll={
            canUseResource && canApproveBatch
              ? { count: batch.length, loading: approveAllLoading, onApprove: handleApproveAll }
              : undefined
          }
          onTabChange={handleTabChange}
        />
      )}
      <InterventionContent
        showsConversation
        actionsPortalTarget={actionsPortalTarget}
        intervention={activeIntervention}
        key={activeIntervention.toolCallId}
      />
    </ChatInput>
  );
});

export default InterventionBar;
