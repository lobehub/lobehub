'use client';

import type { ConversationContext } from '@lobechat/types';
import { Button, Flexbox, Modal, Text } from '@lobehub/ui';
import { type ReactNode, useMemo, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import RowsSketch from '@/components/Skeleton/Sketch/Rows';
import { useChatInputStore } from '@/features/ChatInput/store';
import { createTurnClient } from '@/services/goAgentRuntime';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { visibleTurnBranch } from '@/store/chat/utils/turnBranch';
import { fileChatSelectors, useFileStore } from '@/store/file';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { dataSelectors, useConversationStore } from '../store';
import { useEffectiveConversationModelConfig } from '../store/utils/effectiveModel';
import { LastRequest, NextRequest } from './ContextBudget';
import { LlmCalls } from './LlmCalls';
import { includeDraft, type TurnBudgetDetails } from './turnContext';
import { turnForTopic } from './turnRun';
import { turnBudgetIdentity, type TurnBudgetRequest, useTurnBudget } from './useTurnBudget';
import { TurnControlScope } from './useTurnControl';

const noSubscription = () => () => {};
const noSnapshot = () => undefined;
const ScopedBudget = ({
  children,
  request,
}: {
  children: (details: TurnBudgetDetails) => ReactNode;
  request: TurnBudgetRequest;
}) => {
  const { t } = useTranslation('chat');
  const { data, error, isValidating, mutate } = useTurnBudget(request);

  if (error)
    return (
      <Flexbox gap={8}>
        <Text>{t('turn.context.unavailable')}</Text>
        <Button loading={isValidating} onClick={() => void mutate()}>
          {t('turn.context.reload')}
        </Button>
      </Flexbox>
    );
  return data ? children(data) : <RowsSketch />;
};

const ContextModal = ({
  context,
  onClose,
}: {
  context: ConversationContext;
  onClose: () => void;
}) => {
  const { t } = useTranslation(['chat', 'common']);
  const { agentId, topicId, threadId } = context;
  const selected = useEffectiveConversationModelConfig(context);
  const session = useChatStore((s) => turnForTopic(s, topicId, threadId));
  const snapshot = useSyncExternalStore(
    session?.subscribe ?? noSubscription,
    session?.getSnapshot ?? noSnapshot,
    noSnapshot,
  );
  const workspaceId = useActiveWorkspaceId();
  const liveId = useChatStore((s) => {
    if (session) return session.operationId;
    if (!topicId) return;
    const running = topicSelectors.getTopicById(topicId)(s)?.metadata?.runningOperation;
    if (running?.engine === 'go-v1' && (running.threadId ?? null) === (threadId ?? null))
      return running.operationId;
  });
  const { operationId } = useConversationStore((s) =>
    visibleTurnBranch(
      dataSelectors.dbMessages(s),
      dataSelectors.displayMessages(s),
      context,
      liveId,
    ),
  );
  const turn = session?.operationId === operationId ? session : undefined;
  const view = turn ? snapshot : undefined;
  const model = view?.model ?? selected.model;
  const provider = view?.provider ?? selected.provider;
  const client = useMemo(() => turn?.client ?? createTurnClient(workspaceId), [turn, workspaceId]);
  const draft = useChatInputStore((s) => s.markdownContent ?? '');
  const key = messageMapKey(context);
  const extras = useFileStore(
    (s) =>
      fileChatSelectors.chatUploadFileList(key)(s).length > 0 ||
      fileChatSelectors.chatContextSelections(key)(s).length > 0,
  );
  const accountId = useUserStore(userProfileSelectors.userId);
  const scope = snapshot?.scope;
  const active = !!turn;
  const evidence = JSON.stringify([
    active,
    view?.generation,
    view?.historyRev,
    view?.llmCallId,
    view?.openCalls.map(({ dispatchId }) => dispatchId),
  ]);
  const request: TurnBudgetRequest | undefined =
    accountId &&
    !context.agentShareId &&
    !context.topicShareId &&
    agentId &&
    model &&
    provider &&
    (!scope || scope === 'owner')
      ? {
          active,
          client,
          evidence,
          operationId,
          query: { agentId, model, provider, topicId, threadId },
        }
      : undefined;
  return (
    <Modal
      open
      footer={null}
      styles={{ wrapper: { width: '100vw', height: '100dvh' } }}
      title={t('turn.context.title')}
      width={'min(540px, calc(100vw - 32px))'}
      onCancel={onClose}
    >
      <Flexbox
        gap={16}
        style={{ maxHeight: 'min(70vh, calc(100dvh - 144px))', overflowY: 'auto', minWidth: 0 }}
      >
        {!request ? (
          <Text>{t('turn.context.unavailable')}</Text>
        ) : (
          <TurnControlScope client={client} identity={turnBudgetIdentity(request)}>
            <ScopedBudget request={request}>
              {(result) => (
                <>
                  <Text fontSize={12} type={'secondary'}>
                    {[
                      result.preview.provider + ' · ' + result.preview.model,
                      t(threadId ? 'turn.context.branch' : 'turn.context.main'),
                      result.preview.sampledAt !== undefined &&
                        t('turn.context.quickUpdated', {
                          time: new Date(result.preview.sampledAt).toLocaleTimeString(),
                        }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  <NextRequest extraDraft={extras} value={includeDraft(result.preview, draft)} />
                  <LastRequest value={result.last} />
                  <LlmCalls llmCalls={result.llmCalls} more={result.moreLlmCalls} />
                </>
              )}
            </ScopedBudget>
          </TurnControlScope>
        )}
      </Flexbox>
    </Modal>
  );
};

export default ContextModal;
