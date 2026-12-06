'use client';

import { Button, Flexbox, Icon, toast, Tooltip } from '@lobehub/ui';
import { ArrowRightIcon, InfoIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { NoticeAlert } from '@/components/NoticeAlert';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useSingleton } from '@/hooks/useSingleton';
import { useAnalytics } from '@/libs/analytics/client';

import { useConversationStore } from '../../store';
import { useEffectiveConversationModelConfig } from '../../store/utils/effectiveModel';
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

/**
 * Title and tooltip by what broke the cache. A switch of model or tools is the user's own recent
 * action, so its title names it; an idle pause is invisible to them, so that title leads with the
 * length they can see and leaves the cause to the tooltip.
 */
const REASON_KEYS = {
  expired: { info: 'input.idleCache.info', title: 'input.idleCache.title' },
  modelChanged: {
    info: 'input.idleCache.modelChangedInfo',
    title: 'input.idleCache.modelChangedTitle',
  },
  toolsChanged: {
    info: 'input.idleCache.toolsChangedInfo',
    title: 'input.idleCache.toolsChangedTitle',
  },
} as const satisfies Record<CacheBreakReason, { info: string; title: string }>;

/**
 * Tells the user, in plain words, that the long conversation's next reply costs more, and offers a
 * fresh conversation for a new question. It never blocks the send: continuing here is a valid
 * choice.
 *
 * The line leads with what people can see and the price: a switch of model or tools they just made,
 * or else the conversation's length, with the idle pause that let the provider drop the prompt
 * cache explained in the tooltip (see `REASON_KEYS`). The button states the action and its effect
 * but no amount: a fresh conversation's own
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
  const model = useEffectiveConversationModelConfig(context);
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

  // Once per reply and reason: a newer reply or another cause of the lost cache counts anew, and
  // switching back to a cause already shown for this reply does not.
  const trackedShownKeys = useSingleton(() => new Set<string>());
  useEffect(() => {
    if (!noticeKey || !analytics || trackedShownKeys.has(noticeKey)) return;
    trackedShownKeys.add(noticeKey);
    track(NOTICE_EVENTS.shown);
  }, [analytics, noticeKey, track]);

  const handleNewTopic = useCallback(async () => {
    track(NOTICE_EVENTS.newTopic);
    setOpening(true);
    try {
      const moved = await continueInNewTopic({ context, editor, model });
      if (!moved) toast.error(t('input.idleCache.draftNotMoved'));
    } finally {
      setOpening(false);
    }
  }, [context, editor, model, t, track]);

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
              {t(REASON_KEYS[notice.reason].title, {
                amount: formatAmount(notice.cost.coldCost),
              })}
            </span>
            {!isMobile && (
              <Tooltip
                title={t(REASON_KEYS[notice.reason].info, {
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
