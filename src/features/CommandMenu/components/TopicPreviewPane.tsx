import { Button, Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { markdownToTxt } from '@/utils/markdownToTxt';

import { useScopedAgents } from '../hooks/useScopedAgents';
import { type TopicPreviewPayload, useTopicPreview } from '../hooks/useTopicPreview';
import type { TopicPreviewTarget } from '../types';
import { formatSearchResultDate } from '../utils/messageSnippet';
import {
  type MessageSpeakerAgent,
  resolvePreviewMessageAgent,
  resolvePreviewTopicAgent,
} from '../utils/messageSpeaker';
import {
  computeMatchedPreviewScrollTop,
  resolveMatchedPreviewFocusElement,
} from '../utils/topicPreviewTarget';
import HighlightedText from './HighlightedText';
import { MessageSpeakerAvatar, useResolvedMessageSpeaker } from './MessageSpeakerAvatar';

const skeletonPulse = stylex.keyframes({
  '0%': { opacity: 0.45 },
  '50%': { opacity: 0.9 },
  '100%': { opacity: 0.45 },
});

const styles = stylex.create({
  body: {
    overflowY: 'auto',
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: 10,
    minHeight: 0,
    paddingBlock: 12,
    paddingInline: 14,
    transition: 'opacity 120ms ease',
  },
  empty: {
    display: 'flex',
    flex: '1',
    alignItems: 'center',
    justifyContent: 'center',
    paddingBlock: 24,
    paddingInline: 24,
    fontSize: 14,
    color: cssVar.colorTextTertiary,
    textAlign: 'center',
  },
  message: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    paddingBlock: 8,
    paddingInline: 10,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: cssVar.borderRadius,
  },
  messageContent: {
    fontSize: 14,
    lineHeight: 1.55,
    color: cssVar.colorText,
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  },
  messageHeader: {
    display: 'flex',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  messageMatched: {
    backgroundColor: cssVar.colorFillTertiary,
    borderColor: cssVar.colorBorderSecondary,
  },
  messageMeta: {
    flexShrink: 0,
    fontSize: 11,
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
  },
  messageRole: {
    overflow: 'hidden',
    fontSize: 12,
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  messageSpeaker: {
    display: 'flex',
    gap: 6,
    alignItems: 'center',
    minWidth: 0,
  },
  notice: {
    paddingBlock: 2,
    fontSize: 12,
    color: cssVar.colorTextTertiary,
    textAlign: 'center',
  },
  pane: {
    overflow: 'hidden',
    display: {
      'default': 'flex',
      '@media (max-width: 819px)': 'none',
    },
    flex: '1',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    height: '100%',
    backgroundColor: cssVar.colorBgContainerSecondary,
  },
  refreshing: {
    opacity: 0.55,
  },
  skeletonBlock: {
    height: 12,
    borderRadius: cssVar.borderRadiusSM,
    backgroundColor: cssVar.colorFillTertiary,
    animationDuration: {
      '@media (prefers-reduced-motion: reduce)': '0s',
      'default': '1.4s',
    },
    animationIterationCount: 'infinite',
    animationName: skeletonPulse,
    animationTimingFunction: 'ease-in-out',
  },
  skeletonLong: {
    width: '88%',
  },
  skeletonMedium: {
    width: '62%',
  },
  skeletonRow: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    paddingBlock: 8,
    paddingInline: 10,
  },
  skeletonShort: {
    width: '24%',
  },
});

interface TopicPreviewMessageRowProps {
  agent: MessageSpeakerAgent | null;
  highlightQuery?: string;
  isMatched: boolean;
  item: NonNullable<TopicPreviewPayload>['items'][number];
}

const TopicPreviewMessageRow = memo<TopicPreviewMessageRowProps>(
  ({ agent, highlightQuery, isMatched, item }) => {
    const speaker = useResolvedMessageSpeaker({
      agent,
      content: item.content,
      metadata: item.metadata,
      role: item.role,
      sender: item.sender,
    });
    const contentText = markdownToTxt(item.content) || item.content;

    return (
      <div
        data-preview-matched={isMatched ? 'true' : undefined}
        {...stylex.props(styles.message, isMatched && styles.messageMatched)}
      >
        <div {...stylex.props(styles.messageHeader)}>
          <div {...stylex.props(styles.messageSpeaker)}>
            <MessageSpeakerAvatar size={16} speaker={speaker} />
            <span {...stylex.props(styles.messageRole)}>{speaker.label}</span>
          </div>
          <span {...stylex.props(styles.messageMeta)}>
            {formatSearchResultDate(item.createdAt)}
          </span>
        </div>
        <div {...stylex.props(styles.messageContent)}>
          {highlightQuery ? (
            <HighlightedText query={highlightQuery} text={contentText} />
          ) : (
            contentText
          )}
        </div>
      </div>
    );
  },
);

TopicPreviewMessageRow.displayName = 'CommandMenuTopicPreviewMessageRow';

export type TopicPreviewEmptyMode = 'no-results' | 'search-empty' | 'select-topic';

interface TopicPreviewPaneProps {
  emptyMode?: TopicPreviewEmptyMode;
  isRefreshing?: boolean;
  preloadTargets?: readonly TopicPreviewTarget[];
  target: TopicPreviewTarget | undefined;
}

const TopicPreviewPane = memo<TopicPreviewPaneProps>(
  ({ emptyMode = 'select-topic', isRefreshing = false, preloadTargets, target }) => {
    const { t } = useTranslation('common');
    const bodyRef = useRef<HTMLDivElement>(null);
    const { data, isLoading, retry, status } = useTopicPreview(target, {
      preloadEnabled: !isRefreshing,
      preloadTargets,
    });
    const resolvedAgentId = target?.agentId ?? data?.topic.agentId ?? undefined;
    const { options: scopedAgentOptions } = useScopedAgents(resolvedAgentId);
    const scopedAgentById = useMemo(
      () => new Map(scopedAgentOptions.map((item) => [item.id, item])),
      [scopedAgentOptions],
    );
    const topicAgent = useMemo<MessageSpeakerAgent | null>(
      () =>
        resolvePreviewTopicAgent({
          resolvedAgentId,
          scopedAgentById,
          target,
        }),
      [resolvedAgentId, scopedAgentById, target],
    );

    useEffect(() => {
      if (status !== 'ready' || !data || data.items.length === 0) return;
      const container = bodyRef.current;
      if (!container) return;

      if (data.matchedMessageId) {
        const focusTarget = resolveMatchedPreviewFocusElement(container);
        if (focusTarget) {
          const containerRect = container.getBoundingClientRect();
          const targetRect = focusTarget.getBoundingClientRect();
          container.scrollTop = computeMatchedPreviewScrollTop({
            containerClientHeight: container.clientHeight,
            containerScrollTop: container.scrollTop,
            containerTop: containerRect.top,
            matchedHeight: targetRect.height,
            matchedTop: targetRect.top,
          });
        }
        return;
      }

      container.scrollTop = container.scrollHeight;
    }, [data, status, target?.aroundMessageId, target?.highlightQuery, target?.topicId]);

    if (!target) {
      return (
        <aside data-testid="cmdk-topic-preview-pane" {...stylex.props(styles.pane)}>
          {emptyMode !== 'no-results' && (
            <div {...stylex.props(styles.empty)}>
              {t(
                emptyMode === 'search-empty'
                  ? 'cmdk.preview.searchEmptyHint'
                  : 'cmdk.preview.emptyHint',
              )}
            </div>
          )}
        </aside>
      );
    }

    return (
      <aside data-testid="cmdk-topic-preview-pane" {...stylex.props(styles.pane)}>
        {isLoading && (
          <div data-testid="cmdk-topic-preview-loading" {...stylex.props(styles.body)}>
            {[0, 1, 2].map((index) => (
              <div key={index} {...stylex.props(styles.skeletonRow)}>
                <div {...stylex.props(styles.skeletonBlock, styles.skeletonShort)} />
                <div {...stylex.props(styles.skeletonBlock, styles.skeletonLong)} />
                <div {...stylex.props(styles.skeletonBlock, styles.skeletonMedium)} />
              </div>
            ))}
          </div>
        )}

        {status === 'error' && (
          <Flexbox align="center" flex={1} justify="center" padding={24}>
            <AsyncError
              align="center"
              title={t('cmdk.preview.error')}
              variant="inline"
              action={
                <Button
                  size="small"
                  variant="outline"
                  onClick={() => void retry()}
                  onMouseDown={(event) => event.preventDefault()}
                >
                  {t('cmdk.search.retry')}
                </Button>
              }
            />
          </Flexbox>
        )}

        {status === 'ready' && data === null && (
          <div {...stylex.props(styles.empty, isRefreshing && styles.refreshing)}>
            {t('cmdk.preview.unavailable')}
          </div>
        )}

        {status === 'ready' && data && data.items.length === 0 && (
          <div {...stylex.props(styles.empty, isRefreshing && styles.refreshing)}>
            {t('cmdk.preview.noMessages')}
          </div>
        )}

        {status === 'ready' && data && data.items.length > 0 && (
          <div ref={bodyRef} {...stylex.props(styles.body, isRefreshing && styles.refreshing)}>
            {data.hasEarlier && (
              <div {...stylex.props(styles.notice)}>… {t('cmdk.preview.earlierHidden')}</div>
            )}

            {data.items.map((item) => {
              const isMatched = Boolean(data.matchedMessageId && item.id === data.matchedMessageId);
              const messageAgent = resolvePreviewMessageAgent({
                itemAgentId: item.agentId,
                resolvedAgentId,
                scopedAgentById,
                topicAgent,
              });

              return (
                <TopicPreviewMessageRow
                  agent={messageAgent}
                  highlightQuery={target.highlightQuery}
                  isMatched={isMatched}
                  item={item}
                  key={item.id}
                />
              );
            })}

            {data.hasLater && (
              <div {...stylex.props(styles.notice)}>… {t('cmdk.preview.laterHidden')}</div>
            )}
          </div>
        )}
      </aside>
    );
  },
);

TopicPreviewPane.displayName = 'CommandMenuTopicPreviewPane';

export default TopicPreviewPane;
