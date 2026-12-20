'use client';

import type { ConversationContext, LoopContext } from '@lobechat/types';
import { Button, Flexbox, Modal, Spin, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useChatInputStore } from '@/features/ChatInput/store';
import { createLoopClient } from '@/services/agentLoop';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { fileChatSelectors, useFileStore } from '@/store/file';

import { dataSelectors, useConversationStore } from '../store';
import { useEffectiveConversationModelConfig } from '../store/utils/effectiveModel';
import {
  branchOperation,
  confirmedBudget,
  includeDraft,
  inputCapacity,
  type LoopBudgetDetails,
  readLoopContext,
} from './loopContext';
import { LoopRouteDetails } from './LoopRouteDetails';
import { loopForTopic } from './loopRun';

const noSubscription = () => () => {};
const noSnapshot = () => undefined;
const sectionLabels = {
  system: 'loop.context.section.system',
  tools: 'loop.context.section.tools',
  history: 'loop.context.section.history',
  results: 'loop.context.section.results',
  calls: 'loop.context.section.calls',
  reasoning: 'loop.context.section.reasoning',
  references: 'loop.context.section.references',
  signatures: 'loop.context.section.signatures',
  media: 'loop.context.section.media',
  window: 'loop.context.section.window',
  media_tokens: 'loop.context.section.media_tokens',
  dynamic_tools: 'loop.context.section.dynamic_tools',
  uncommitted_tail: 'loop.context.section.uncommitted',
} as const;
const number = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });

const Speed = ({ speed }: { speed: NonNullable<LoopContext['speed']> }) => {
  const { t } = useTranslation('chat');
  const {
    firstKind,
    firstTokenMs,
    visibleMs,
    tokensPerSecond,
    overallTokensPerSecond,
    source,
    partial,
  } = speed;
  const metrics = [
    firstTokenMs !== undefined &&
      [
        t('loop.context.first', { ms: number(firstTokenMs) }),
        firstKind && t(`loop.context.first.${firstKind}`),
      ]
        .filter(Boolean)
        .join(' · '),
    visibleMs !== undefined && t('loop.context.visible', { ms: number(visibleMs) }),
    tokensPerSecond !== undefined && t('loop.context.speed', { speed: number(tokensPerSecond) }),
    overallTokensPerSecond !== undefined &&
      t('loop.context.throughput', { speed: number(overallTokensPerSecond) }),
  ].filter(Boolean);
  if (!metrics.length) return null;
  const labels = [
    source === 'estimated' ? t('loop.context.speed.estimate') : source,
    partial && t('loop.context.speed.partial'),
  ].filter(Boolean);
  return (
    <Flexbox gap={2}>
      {metrics.map((line, index) => (
        <Text key={index} type={'secondary'}>
          {line}
        </Text>
      ))}
      {labels.length > 0 && (
        <Text fontSize={12} type={'secondary'}>
          {labels.join(' · ')}
        </Text>
      )}
    </Flexbox>
  );
};
const usageFields = {
  totalTokens: 'loop.context.total',
  cacheRead: 'loop.context.cacheRead',
  cacheWrite: 'loop.context.cacheWrite',
  reasoningTokens: 'loop.context.reasoningUsage',
} as const;

const BudgetCard = ({
  value,
  preview = false,
  extraDraft = false,
}: {
  value: LoopContext;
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
  const stats = Object.entries(usageFields).flatMap(([field, key]) => {
    const amount = value.usage?.[field];
    return typeof amount === 'number' ? [t(key, { amount: number(amount) })] : [];
  });
  const unknown = t('loop.context.unknown');
  const output = value.usage?.outputTokens;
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
        <Text weight={600}>{t(preview ? 'loop.context.next' : 'loop.context.last')}</Text>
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
          {t(value.estimated ? 'loop.context.estimate' : 'loop.context.measured')}
        </Text>
      </Flexbox>
      {preview ? (
        <Text>
          {t('loop.context.capacity', {
            available: capacity ? number(capacity.available) : unknown,
            reserved: number(value.reserved),
          })}
        </Text>
      ) : (
        <Text>
          {t('loop.context.output', {
            output: typeof output === 'number' ? number(output) : unknown,
            remaining: capacity ? number(Math.max(0, value.window - value.input)) : unknown,
          })}
        </Text>
      )}
      {preview && !uncertain && value.budget !== undefined && (
        <Text type={'secondary'}>
          {t('loop.context.inputLimit', { amount: number(value.budget) })}
          {value.safetyMargin !== undefined &&
            ' · ' + t('loop.context.safety', { amount: number(value.safetyMargin) })}
        </Text>
      )}
      {preview && !uncertain && value.compressionThreshold !== undefined && (
        <Text type={'secondary'}>
          {t('loop.context.beforeCompression', {
            threshold: number(value.compressionThreshold),
            remaining:
              capacity?.beforeCompression === undefined
                ? unknown
                : number(capacity.beforeCompression),
          })}
        </Text>
      )}
      {preview && !value.sections.some(({ id }) => id === 'draft') && (
        <Text type={'secondary'}>{t('loop.context.noDraft')}</Text>
      )}
      {!preview && stats.length > 0 && <Text type={'secondary'}>{stats.join(' · ')}</Text>}
      {!preview && value.disposition === 'sent' && !value.usage && (
        <Text type={'secondary'}>{t('loop.context.missingUsage')}</Text>
      )}
      {!!value.media && (
        <Text type={'secondary'}>
          {t('loop.context.mediaCount', { amount: number(value.media) })}
        </Text>
      )}
      {!uncertain && preview && value.remaining < 0 && (
        <Text type={'danger'}>{t('loop.context.over', { count: Math.abs(value.remaining) })}</Text>
      )}
      {value.sections
        .filter((section) => section.tokens > 0)
        .map((section) => (
          <Flexbox horizontal gap={10} justify={'space-between'} key={section.id} wrap={'wrap'}>
            <Text type={'secondary'}>
              {section.id === 'draft' ? t('loop.context.draft') : label(section.id, section.label)}
            </Text>
            <Text>
              {section.estimated ? '≈ ' : ''}
              {number(section.tokens)}
            </Text>
          </Flexbox>
        ))}
      {!preview && value.rawInput !== undefined && value.rawInput !== value.input && (
        <Text type={'secondary'}>{t('loop.context.raw', { amount: number(value.rawInput) })}</Text>
      )}
      {!!value.adjustment && (
        <Text type={'secondary'}>
          {t('loop.context.adjustment', { value: number(value.adjustment) })}
        </Text>
      )}
      {preview && value.compression === 'may_compress' && (
        <Text type={'warning'}>{t('loop.context.compression')}</Text>
      )}
      {!!value.pendingActions && (
        <Text type={'warning'}>{t('loop.context.pending', { count: value.pendingActions })}</Text>
      )}
      {value.disposition === 'rejected' && (
        <Text type={'danger'}>{t('loop.context.rejected')}</Text>
      )}
      {!preview && value.speed && <Speed speed={value.speed} />}
      {!preview && (
        <LoopRouteDetails calibration={value.calibration} usageSummary={value.usageSummary} />
      )}
      {!!value.unknown?.length && (
        <Text type={'secondary'}>
          {t('loop.context.missing', {
            items: [...new Set(value.unknown.map((id) => label(id, t('loop.context.other'))))].join(
              ', ',
            ),
          })}
        </Text>
      )}
      {extraDraft && <Text type={'secondary'}>{t('loop.context.exclusions')}</Text>}
      <Text fontSize={12} style={{ overflowWrap: 'anywhere' }} type={'secondary'}>
        {[
          value.attemptId,
          value.estimator,
          !preview && value.sampledAt ? new Date(value.sampledAt).toLocaleString() : undefined,
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>
    </Flexbox>
  );
};

const LoopContextModal = ({
  context,
  onClose,
}: {
  context: ConversationContext;
  onClose: () => void;
}) => {
  const { t } = useTranslation(['chat', 'common']);
  const { agentId, topicId, threadId } = context;
  const selected = useEffectiveConversationModelConfig(context);
  const loop = useChatStore((s) => loopForTopic(s, topicId, threadId));
  const view = useSyncExternalStore(
    loop?.subscribe ?? noSubscription,
    loop?.getSnapshot ?? noSnapshot,
    noSnapshot,
  );
  const workspaceId = useActiveWorkspaceId();
  const historyId = useConversationStore((s) =>
    branchOperation(dataSelectors.dbMessages(s), topicId, threadId),
  );
  const operationId = useChatStore((s) => {
    if (loop) return loop.operationId;
    if (!topicId) return;
    const meta = topicSelectors.getTopicById(topicId)(s)?.metadata;
    const running = meta?.runningOperation;
    if (running?.engine === 'go-v1' && (running.threadId ?? null) === (threadId ?? null))
      return running.operationId;
    return historyId ?? (!threadId ? meta?.lastSettledOperationId : undefined);
  });
  const model = view?.context?.model ?? selected.model;
  const provider = view?.context?.provider ?? selected.provider;
  const client = useMemo(() => loop?.client ?? createLoopClient(workspaceId), [loop, workspaceId]);
  const draft = useChatInputStore((s) => s.markdownContent ?? '');
  const key = messageMapKey(context);
  const extras = useFileStore(
    (s) =>
      fileChatSelectors.chatUploadFileList(key)(s).length > 0 ||
      fileChatSelectors.chatContextSelections(key)(s).length > 0,
  );
  const [revision, setRevision] = useState(0);

  const [loaded, setLoaded] = useState<{
    key: string;
    identity: string;
    value: LoopBudgetDetails | 'error';
  }>();
  const scope = view?.scope;
  const identity = JSON.stringify([workspaceId, agentId, topicId, threadId, operationId, scope]);
  const requestKey = JSON.stringify([
    key,
    workspaceId,
    agentId,
    model,
    provider,
    operationId,
    threadId,
    topicId,
    revision,
    scope,
    view?.generation,
    view?.historyRev,
    view?.context?.attemptId,
    view?.context?.disposition,
    view?.context?.evidenceVersion,
    view?.pendingActions.map((action) => [action.actionId, action.version]),
  ]);
  const result =
    !agentId || !model || !provider || (scope && scope !== 'owner')
      ? 'error'
      : loaded?.key === requestKey
        ? loaded.value
        : undefined;
  // Only an authorized version change invalidates the source. Typing a draft never issues a request.
  useEffect(() => {
    if (!agentId || !model || !provider || (scope && scope !== 'owner')) return;
    const controller = new AbortController();
    const complete = (value: LoopBudgetDetails | 'error') => {
      const receivedAt = Date.now();
      if (!controller.signal.aborted)
        setLoaded((previous) => ({
          key: requestKey,
          identity,
          value:
            value === 'error'
              ? value
              : confirmedBudget(
                  {
                    ...value,
                    preview: { ...value.preview, sampledAt: value.preview.sampledAt ?? receivedAt },
                  },
                  previous?.identity === identity && previous.value !== 'error'
                    ? previous.value
                    : undefined,
                ),
        }));
    };
    void readLoopContext(
      client,
      { agentId, model, provider, topicId, threadId },
      operationId,
      controller.signal,
    )
      .then(complete)
      .catch(() => complete('error'));
    return () => controller.abort();
  }, [
    agentId,
    client,
    model,
    provider,
    operationId,
    threadId,
    topicId,
    requestKey,
    scope,
    identity,
  ]);
  return (
    <Modal
      open
      footer={null}
      styles={{ wrapper: { width: '100vw', height: '100dvh' } }}
      title={t('loop.context.title')}
      width={'min(540px, calc(100vw - 32px))'}
      onCancel={onClose}
    >
      <Flexbox
        gap={12}
        style={{ maxHeight: 'min(70vh, calc(100dvh - 144px))', overflowY: 'auto', minWidth: 0 }}
      >
        {!result ? (
          <Spin />
        ) : result === 'error' ? (
          <Flexbox gap={8}>
            <Text>{t('loop.context.unavailable')}</Text>
            <Button size={'small'} onClick={() => setRevision((r) => r + 1)}>
              {t('loop.context.reload')}
            </Button>
          </Flexbox>
        ) : (
          <>
            <Flexbox horizontal gap={10} justify={'space-between'} wrap={'wrap'}>
              <Text type={'secondary'}>
                {t(threadId ? 'loop.context.branch' : 'loop.context.main')}
              </Text>
              {result.preview.sampledAt !== undefined && (
                <Text type={'secondary'}>
                  {t('loop.context.quickUpdated', {
                    time: new Date(result.preview.sampledAt).toLocaleTimeString(),
                  })}
                </Text>
              )}
            </Flexbox>
            <BudgetCard preview extraDraft={extras} value={includeDraft(result.preview, draft)} />
            {result.last ? (
              <BudgetCard value={result.last} />
            ) : (
              <Text type={'secondary'}>{t('loop.context.empty')}</Text>
            )}
            {view?.context?.disposition === 'unknown' && (
              <Text type={'warning'}>{t('loop.context.unconfirmed')}</Text>
            )}
            {view?.context?.disposition === 'prepared' && (
              <Text type={'secondary'}>{t('loop.context.prepared')}</Text>
            )}
          </>
        )}
      </Flexbox>
    </Modal>
  );
};

export default LoopContextModal;
