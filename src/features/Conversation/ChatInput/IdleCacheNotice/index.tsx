'use client';

import { Button, Flexbox, Icon, toast, Tooltip } from '@lobehub/ui';
import { ArrowRightIcon, InfoIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { NoticeAlert } from '@/components/NoticeAlert';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useAnalytics } from '@/libs/analytics/client';

import { useConversationStore } from '../../store';
import { continueInNewTopic } from './continueInNewTopic';
import type { CacheBreakReason } from './promptCacheState';
import { toIdleCacheNoticeKey, useIdleCacheNotice } from './useIdleCacheNotice';

/**
 * Whole cents read naturally next to each other ("about $1.43, usually about $0.15"); a reply
 * cheaper than a cent never needs the notice's precision.
 */
const formatAmount = (usd: number) =>
  usd < 0.01
    ? '<$0.01'
    : `$${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(usd)}`;

/**
 * Analytics events of the notice. Each carries only why the cache was lost, its lifetime and an
 * spm, no conversation, message, cost or file data.
 */
const NOTICE_EVENTS = {
  dismissed: { name: 'idle_cache_notice_dismissed', spm: 'chat.idle_cache_notice.dismiss.clicked' },
  newTopic: {
    name: 'idle_cache_notice_new_topic',
    spm: 'chat.idle_cache_notice.new_topic.clicked',
  },
  shown: { name: 'idle_cache_notice_shown', spm: 'chat.idle_cache_notice.shown' },
} as const;

/** Tooltip explaining why the next reply re-reads the conversation, by what broke the cache. */
const INFO_KEYS = {
  expired: 'input.idleCache.info',
  modelChanged: 'input.idleCache.modelChangedInfo',
  toolsChanged: 'input.idleCache.toolsChangedInfo',
} as const satisfies Record<CacheBreakReason, string>;

/**
 * Tells the user, in plain words, that the long conversation's next reply costs more, and offers a
 * fresh conversation for a new question. It never blocks the send: continuing here is a valid
 * choice.
 *
 * The line leads with what people can see, a long conversation and the price; why it costs more
 * right now (they paused long enough for the provider to drop the prompt cache, switched models,
 * or changed the agent's tools) lives in the tooltip. The button states the action and its effect but no amount: a fresh conversation's own
 * cost (system prompt, tools, attachments) is not estimated, so a precise saving would overclaim.
 */
const IdleCacheNotice = memo(() => {
  const { t } = useTranslation('chat');
  const notice = useIdleCacheNotice();
  const [context, editor, dismiss] = useConversationStore((s) => [
    s.context,
    s.editor,
    s.dismissIdleCacheNotice,
  ]);
  const [opening, setOpening] = useState(false);
  // A tooltip has no hover on a phone; the title and the button carry the decision alone.
  const isMobile = useIsMobile();
  const { analytics } = useAnalytics();
  const reason = notice?.reason;
  const noticeKey = notice
    ? toIdleCacheNoticeKey(notice.snapshot.messageId, notice.reason)
    : undefined;
  const ttlSeconds = notice?.snapshot.ttlSeconds;

  const track = useCallback(
    (event: (typeof NOTICE_EVENTS)[keyof typeof NOTICE_EVENTS]) => {
      try {
        analytics?.track({ name: event.name, properties: { reason, spm: event.spm, ttlSeconds } });
      } catch {
        // silently ignore tracking errors to avoid affecting business logic
      }
    },
    [analytics, reason, ttlSeconds],
  );

  // Once per reply and reason: a newer reply or another cause of the lost cache counts anew.
  const trackedShownKeyRef = useRef<string>(undefined);
  useEffect(() => {
    if (!noticeKey || !analytics || trackedShownKeyRef.current === noticeKey) return;
    trackedShownKeyRef.current = noticeKey;
    track(NOTICE_EVENTS.shown);
  }, [analytics, noticeKey, track]);

  const handleNewTopic = useCallback(async () => {
    track(NOTICE_EVENTS.newTopic);
    setOpening(true);
    try {
      const moved = await continueInNewTopic({ context, editor });
      if (!moved) toast.error(t('input.idleCache.draftNotMoved'));
    } finally {
      setOpening(false);
    }
  }, [context, editor, t, track]);

  if (!notice) return null;

  return (
    <Flexbox paddingBlock={'0 8px'}>
      <NoticeAlert
        closable
        showIcon
        type={'info'}
        action={
          <Button
            icon={ArrowRightIcon}
            iconPosition={'end'}
            loading={opening}
            size={'small'}
            onClick={handleNewTopic}
          >
            {t('input.idleCache.newTopic')}
          </Button>
        }
        title={
          <Flexbox horizontal align={'center'} gap={4}>
            <span>
              {t('input.idleCache.title', { amount: formatAmount(notice.cost.coldCost) })}
            </span>
            {!isMobile && (
              <Tooltip
                title={t(INFO_KEYS[notice.reason], {
                  usual: formatAmount(notice.cost.warmCost),
                })}
              >
                <Icon icon={InfoIcon} size={14} style={{ cursor: 'help', flex: 'none' }} />
              </Tooltip>
            )}
          </Flexbox>
        }
        onClose={() => {
          track(NOTICE_EVENTS.dismissed);
          dismiss(toIdleCacheNoticeKey(notice.snapshot.messageId, notice.reason));
        }}
      />
    </Flexbox>
  );
});

IdleCacheNotice.displayName = 'IdleCacheNotice';

export default IdleCacheNotice;

export { toTTLLookup } from './promptCacheState';
export { useIdleCacheNotice, usePromptCacheState } from './useIdleCacheNotice';
