'use client';

import type { ConversationContext, TurnContext } from '@lobechat/types';
import { Button, Flexbox, Modal, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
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
import { LlmCalls } from './LlmCalls';
import { RequestUsage } from './RequestUsage';
import { includeDraft, inputCapacity, type TurnBudgetDetails } from './turnContext';
import { turnForTopic } from './turnRun';
import { turnBudgetIdentity, type TurnBudgetRequest, useTurnBudget } from './useTurnBudget';
import { TurnControlScope } from './useTurnControl';

const noSubscription = () => () => {};
const noSnapshot = () => undefined;
const sectionLabels = {
  system: 'turn.context.section.system',
  tools: 'turn.context.section.tools',
  history: 'turn.context.section.history',
  results: 'turn.context.section.results',
  calls: 'turn.context.section.calls',
  reasoning: 'turn.context.section.reasoning',
  references: 'turn.context.section.references',
  signatures: 'turn.context.section.signatures',
  media: 'turn.context.section.media',
  window: 'turn.context.section.window',
  media_tokens: 'turn.context.section.media_tokens',
  dynamic_tools: 'turn.context.section.dynamic_tools',
  uncommitted_tail: 'turn.context.section.uncommitted',
} as const;
const number = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });

const BudgetCard = ({
  value,
  preview = false,
  extraDraft = false,
}: {
  value: TurnContext;
  preview?: boolean;
  extraDraft?: boolean;
}) => {
  const { t } = useTranslation('chat');
  const label = (id: string, fallback: string) => {
    const key = Object.hasOwn(sectionLabels, id)
      ? sectionLabels[id as keyof typeof sectionLabels]
      : undefined;
    return key ? t(key) : fallback;
  };
  const uncertain = !value.window || value.unknown?.includes('window');
  const capacity = inputCapacity(value, extraDraft);
  const unknown = t('turn.context.unknown');
  return (
    <Flexbox
      gap={8}
      padding={14}
      style={{
        border: `1px solid ${cssVar.colorBorderSecondary}`,
        borderRadius: 12,
        flexShrink: 0,
        minWidth: 0,
        maxWidth: '100%',
        overflowWrap: 'anywhere',
      }}
    >
      <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
        <Text weight={600}>{t(preview ? 'turn.context.next' : 'turn.context.last')}</Text>
        <Text type={'secondary'}>
          {value.provider} · {value.model}
        </Text>
      </Flexbox>
      <Flexbox horizontal align={'baseline'} gap={8} wrap={'wrap'}>
        <Text fontSize={22} weight={600}>
          {value.estimated ? '≈ ' : ''}
          {number(value.input)} / {uncertain ? unknown : number(value.window)}
        </Text>
        <Text type={'secondary'}>
          {capacity &&
            (capacity.percent === 0 && value.input > 0
              ? '<' + number(0.1) + '% · '
              : number(capacity.percent) + '% · ')}
          {t(value.estimated ? 'turn.context.estimate' : 'turn.context.measured')}
        </Text>
      </Flexbox>
      {preview ? (
        <Text>
          {t('turn.context.capacity', {
            available: capacity ? number(capacity.available) : unknown,
            reserved: number(value.reserved),
          })}
        </Text>
      ) : (
        <RequestUsage
          remaining={capacity ? Math.max(0, value.window - value.input) : undefined}
          usage={value.usage}
        />
      )}
      {preview && !uncertain && value.budget !== undefined && (
        <Text type={'secondary'}>
          {t('turn.context.inputLimit', { amount: number(value.budget) })}
        </Text>
      )}
      {preview && !uncertain && value.compressionThreshold !== undefined && (
        <Text type={'secondary'}>
          {t('turn.context.beforeCompression', {
            threshold: number(value.compressionThreshold),
            remaining:
              capacity?.beforeCompression === undefined
                ? unknown
                : number(capacity.beforeCompression),
          })}
        </Text>
      )}
      {preview && !value.sections.some(({ id }) => id === 'draft') && (
        <Text type={'secondary'}>{t('turn.context.noDraft')}</Text>
      )}
      {!!value.media && (
        <Text type={'secondary'}>
          {t('turn.context.mediaCount', { amount: number(value.media) })}
        </Text>
      )}
      {!uncertain && preview && value.remaining < 0 && (
        <Text type={'danger'}>{t('turn.context.over', { count: Math.abs(value.remaining) })}</Text>
      )}
      {value.sections
        .filter((section) => section.tokens > 0)
        .map((section) => (
          <Flexbox horizontal gap={10} justify={'space-between'} key={section.id} wrap={'wrap'}>
            <Text type={'secondary'}>
              {section.id === 'draft' ? t('turn.context.draft') : label(section.id, section.label)}
            </Text>
            <Text>
              {section.estimated ? '≈ ' : ''}
              {number(section.tokens)}
            </Text>
          </Flexbox>
        ))}
      {preview && value.compression === 'may_compress' && (
        <Text type={'warning'}>{t('turn.context.compression')}</Text>
      )}
      {!!value.pendingActions && (
        <Text type={'warning'}>{t('turn.context.pending', { count: value.pendingActions })}</Text>
      )}
      {!!value.unknown?.length && (
        <Text type={'secondary'}>
          {t('turn.context.missing', {
            items: [...new Set(value.unknown.map((id) => label(id, t('turn.context.other'))))].join(
              ', ',
            ),
          })}
        </Text>
      )}
      {extraDraft && <Text type={'secondary'}>{t('turn.context.exclusions')}</Text>}
      <Text fontSize={12} style={{ overflowWrap: 'anywhere' }} type={'secondary'}>
        {[
          value.llmCallId,
          value.estimator,
          !preview && value.sampledAt ? new Date(value.sampledAt).toLocaleString() : undefined,
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>
    </Flexbox>
  );
};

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
        gap={12}
        style={{ maxHeight: 'min(70vh, calc(100dvh - 144px))', overflowY: 'auto', minWidth: 0 }}
      >
        {!request ? (
          <Text>{t('turn.context.unavailable')}</Text>
        ) : (
          <TurnControlScope client={client} identity={turnBudgetIdentity(request)}>
            <ScopedBudget request={request}>
              {(result) => (
                <>
                  <Flexbox horizontal gap={10} justify={'space-between'} wrap={'wrap'}>
                    <Text type={'secondary'}>
                      {t(threadId ? 'turn.context.branch' : 'turn.context.main')}
                    </Text>
                    {result.preview.sampledAt !== undefined && (
                      <Text type={'secondary'}>
                        {t('turn.context.quickUpdated', {
                          time: new Date(result.preview.sampledAt).toLocaleTimeString(),
                        })}
                      </Text>
                    )}
                  </Flexbox>
                  <BudgetCard
                    preview
                    extraDraft={extras}
                    value={includeDraft(result.preview, draft)}
                  />
                  {result.last ? (
                    <BudgetCard value={result.last} />
                  ) : (
                    <Text type={'secondary'}>{t('turn.context.firstEstimate')}</Text>
                  )}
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
