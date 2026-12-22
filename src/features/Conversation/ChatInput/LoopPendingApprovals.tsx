'use client';

import type { ConversationContext } from '@lobechat/types';
import { Button, Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { use, useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import InlineErrorText from '@/components/InlineErrorText';
import { LoopContextTrigger } from '@/features/ChatInput/ActionBar/Token/loopContextTrigger';
import { useGatewayReconnect } from '@/hooks/useGatewayReconnect';
import { createLoopClient, LoopRequestError, type PendingLoopAction } from '@/services/agentLoop';
import { useChatStore } from '@/store/chat';
import { watchLoopSuccessors } from '@/store/chat/slices/agentRun/actions/transports/gateway/loopApprovalHints';
import { followQueuedTurn } from '@/store/chat/slices/agentRun/actions/transports/gateway/loopSession';

import LoopApproval, { watchDecisions } from './LoopApproval';
import {
  loopForTopic,
  reconcileApprovals,
  requiresAction,
  useLiveActions,
  useWorkingToolRefresh,
} from './loopRun';
import { LoopControlScope, useLoopControl } from './useLoopControl';

/** A pending action is not owned by the current foreground socket. Non-blocking
 * approvals survive completion, navigation, and additional turns on this branch. */
const LoopPendingApprovals = ({ context }: { context: ConversationContext }) => {
  const { agentId, agentShareId, topicId, threadId, workspaceSlug } = context;
  const enabled = !!use(LoopContextTrigger);
  const loop = useChatStore((s) => loopForTopic(s, topicId, threadId));
  if (!enabled || !topicId || agentShareId) return null;
  const identity = JSON.stringify([workspaceSlug, agentId, topicId, threadId, loop?.operationId]);
  return (
    <LoopControlScope identity={identity}>
      <BranchApprovals context={context} loop={loop} topicId={topicId} />
    </LoopControlScope>
  );
};

const BranchApprovals = ({
  context,
  loop,
  topicId,
}: {
  context: ConversationContext;
  loop: ReturnType<typeof loopForTopic>;
  topicId: string;
}) => {
  const { agentId, threadId, workspaceSlug } = context;
  const { t } = useTranslation('chat');
  const workspaceId = useActiveWorkspaceId();
  const client = useMemo(() => createLoopClient(workspaceId), [workspaceId]);
  const active = loop?.operationId;
  const previous = useRef<PendingLoopAction[] | undefined>(undefined);
  const { data, error, isValidating, mutate } = useLoopControl(
    'loop-pending-approvals',
    (signal) => client.actions(topicId, threadId, signal),
    {
      onError: (cause) => {
        if (cause instanceof LoopRequestError && [401, 403, 404, 410].includes(cause.status))
          previous.current = undefined;
      },
      onSuccess: (page) => {
        const { next, resolved } = reconcileApprovals(previous.current, page?.items, active);
        previous.current = next;
        // Only a trusted branch reread can confirm another tab's decision.
        for (const operationId of resolved) {
          void followQueuedTurn(
            useChatStore.getState,
            { client, operationId, topicId },
            { agentId, threadId, workspaceSlug },
            workspaceId,
          ).catch(() => {});
        }
      },
      revalidateOnFocus: true,
    },
  );
  const items = data?.items ?? [];
  const marker = data?.runningOperation;
  useGatewayReconnect(
    topicId,
    !error &&
      !active &&
      threadId &&
      marker?.threadId === threadId &&
      marker.topicId === topicId &&
      marker.agentId === agentId
      ? marker
      : undefined,
    agentId,
  );
  const refresh = useCallback(() => {
    void mutate();
  }, [mutate]);
  useEffect(() => {
    const revalidate = () => {
      loop?.refresh();
      refresh();
    };
    const stop = watchDecisions(revalidate);
    const detach = watchLoopSuccessors(
      { agentId, topicId, threadId, workspaceId },
      (id) => !!previous.current?.some(({ action }) => action.actionId === id),
      revalidate,
    );
    window.addEventListener('online', revalidate);
    return () => {
      stop?.();
      detach();
      window.removeEventListener('online', revalidate);
    };
  }, [agentId, loop, refresh, threadId, topicId, workspaceId]);
  const parked = useLiveActions(
    items.filter(({ operationId }) => operationId !== active).map(({ action }) => action),
  );
  useWorkingToolRefresh(parked, refresh);
  const pending = parked.filter(requiresAction);
  if (!error && pending.length === 0) return null;

  return (
    <Flexbox
      gap={10}
      paddingBlock={8}
      paddingInline={12}
      style={{
        background: cssVar.colorBgContainer,
        border: `1px solid ${cssVar.colorBorderSecondary}`,
        borderRadius: 12,
        maxHeight: '34vh',
        overflowY: 'auto',
      }}
    >
      {!error ? (
        pending.map((action) => (
          <LoopApproval
            action={action}
            client={client}
            key={action.actionId + '/' + action.version}
            onSettled={refresh}
          />
        ))
      ) : (
        <Flexbox horizontal align={'center'} gap={8}>
          <InlineErrorText>{t('loop.action.loadError')}</InlineErrorText>
          <Button loading={isValidating} onClick={refresh}>
            {t('loop.action.retry')}
          </Button>
        </Flexbox>
      )}
    </Flexbox>
  );
};

export default LoopPendingApprovals;
