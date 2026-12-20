'use client';

import type { ConversationContext } from '@lobechat/types';
import { Button, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { LoopContextTrigger } from '@/features/ChatInput/ActionBar/Token/loopContextTrigger';
import { createLoopClient, LoopRequestError, type PendingLoopAction } from '@/services/agentLoop';
import { useChatStore } from '@/store/chat';
import { watchLoopSuccessors } from '@/store/chat/slices/agentRun/actions/transports/gateway/loopApprovalHints';
import { followQueuedTurn } from '@/store/chat/slices/agentRun/actions/transports/gateway/loopSession';

import LoopApproval, { watchDecisions } from './LoopApproval';
import {
  loopForTopic,
  requiresAction,
  resolvedApprovals,
  useLiveActions,
  useWorkingToolRefresh,
} from './loopRun';

/** A pending action is not owned by the current foreground socket. Non-blocking
 * approvals survive completion, navigation, and additional turns on this branch. */
const LoopPendingApprovals = ({ context }: { context: ConversationContext }) => {
  const { agentId, topicId, threadId, workspaceSlug } = context;
  const { t } = useTranslation('chat');
  const enabled = !!use(LoopContextTrigger);
  const workspaceId = useActiveWorkspaceId();
  const client = useMemo(() => createLoopClient(workspaceId), [workspaceId]);
  const loop = useChatStore((s) => loopForTopic(s, topicId, threadId));
  const active = loop?.operationId;
  const key = JSON.stringify([enabled, workspaceId, agentId, topicId, threadId, active]);
  const [snapshot, setSnapshot] = useState<{ key: string; items?: PendingLoopAction[] }>();
  const previous = useRef<typeof snapshot>(undefined);
  const [revision, invalidate] = useState(0);
  useEffect(() => {
    if (!enabled || !topicId) return;
    let inFlight: AbortController | undefined;
    const reload = () => {
      inFlight?.abort();
      const request = new AbortController();
      inFlight = request;
      void client
        .actions(topicId, threadId, request.signal)
        .then(({ items }) => {
          if (request.signal.aborted) return;
          const before = previous.current?.key === key ? previous.current.items : undefined;
          previous.current = { items, key };
          setSnapshot(previous.current);
          // Re-read the authorized branch instead of trusting another tab's event.
          for (const operationId of resolvedApprovals(before, items, active)) {
            void followQueuedTurn(
              useChatStore.getState,
              { client, operationId, topicId },
              { agentId, threadId, workspaceSlug },
              workspaceId,
            ).catch(() => {});
          }
        })
        .catch((error) => {
          if (request.signal.aborted) return;
          if (error instanceof LoopRequestError && (error.status === 401 || error.status === 403)) {
            previous.current = undefined;
            setSnapshot(undefined);
          } else setSnapshot({ key });
        });
    };
    reload();
    const revalidate = () => {
      loop?.refresh();
      reload();
    };
    const stop = watchDecisions(revalidate);
    const detach = watchLoopSuccessors(
      { agentId, topicId, threadId, workspaceId },
      (id) =>
        previous.current?.key === key &&
        !!previous.current.items?.some(({ action }) => action.actionId === id),
      revalidate,
    );
    window.addEventListener('focus', reload);
    window.addEventListener('online', revalidate);
    return () => {
      inFlight?.abort();
      stop?.();
      detach();
      window.removeEventListener('focus', reload);
      window.removeEventListener('online', revalidate);
    };
  }, [
    active,
    agentId,
    client,
    enabled,
    key,
    loop,
    threadId,
    topicId,
    revision,
    workspaceId,
    workspaceSlug,
  ]);
  const current = snapshot?.key === key ? snapshot : undefined;
  const parked = useLiveActions(
    current?.items?.filter(({ operationId }) => operationId !== active).map(({ action }) => action),
  );
  const refresh = useCallback(() => invalidate((n) => n + 1), []);
  useWorkingToolRefresh(parked, refresh);
  const pending = parked.filter(requiresAction);
  if (!enabled || !topicId || !current || (current.items && pending.length === 0)) return null;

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
      {current.items ? (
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
          <Text type={'secondary'}>{t('loop.action.loadError')}</Text>
          <Button size={'small'} onClick={() => invalidate((n) => n + 1)}>
            {t('loop.action.retry')}
          </Button>
        </Flexbox>
      )}
    </Flexbox>
  );
};

export default LoopPendingApprovals;
