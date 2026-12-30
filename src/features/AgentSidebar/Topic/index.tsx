'use client';

import { CHANNEL_IDLE_REFRESH_MS } from '@lobechat/const';
import {
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  accordionStyles,
  AccordionTrigger,
  ContextMenuTrigger,
  cx,
  Flexbox,
  Spin,
  Text,
} from '@lobehub/ui';
import { useDocumentVisibility, useInterval } from 'ahooks';
import React, { memo, Suspense, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import SectionTitle, { useSectionTriggerStyle } from '@/features/NavPanel/components/SectionTitle';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { useFetchChatTopics } from '@/hooks/useFetchChatTopics';
import {
  liveRefreshInterval,
  type RealtimeTopic,
  RUN_LIVE_REFRESH_MS,
  useRealtimeTopics,
  useRealtimeTopicsStatus,
} from '@/libs/realtime';
import { useBriefStore } from '@/store/brief';
import { useChatStore } from '@/store/chat';
import { operationSelectors, topicSelectors } from '@/store/chat/selectors';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';
import { isMobileSurface } from '@/utils/mobileSurface';

import Actions from './Actions';
import Filter from './Filter';
import { useAgentTopicSources } from './hooks/useAgentTopicSources';
import List from './List';
import ToggleGroups from './ToggleGroups';
import { useTopicActionsDropdownMenu } from './useDropdownMenu';
import ViewAllAction from './ViewAllAction';

/**
 * Cadence of the candidate-gated stale-run sweep. A run whose terminal frame
 * never landed leaves this tab holding a `running` op, so the topic row spins
 * and counts over a finished topic; this is how long that may last before the
 * row is retired. Only armed while `hasVisiblyRunningTopic` is true.
 */
const STALE_RUNNING_TOPIC_SWEEP_INTERVAL = 15_000;

/**
 * Ceiling the cadence backs off to while a sweep keeps retiring nothing — i.e.
 * while the run it is looking at is genuinely alive. An ordinary long run must
 * not be polled at the leak-hunting cadence for its whole duration.
 */
const STALE_RUNNING_TOPIC_SWEEP_MAX_INTERVAL = 120_000;

const CHANNELS: RealtimeTopic[] = [{ kind: 'channel' }];
const ANY_RUN: RealtimeTopic[] = [{ kind: 'operation' }];
const NO_TOPICS: RealtimeTopic[] = [];

interface TopicProps {
  expanded: boolean;
  itemKey: string;
}

const Topic = memo<TopicProps>(({ expanded, itemKey }) => {
  const sectionTriggerStyle = useSectionTriggerStyle();
  const { t } = useTranslation(['topic', 'common']);
  const topicCount = useChatStore((s) => topicSelectors.currentTopicCount(s));
  const cleanupStaleRunningTopics = useChatStore((s) => s.cleanupStaleRunningTopics);
  const settleAllUnbackedTopicRuns = useChatStore((s) => s.settleAllUnbackedTopicRuns);
  const hasVisiblyRunningTopic = useChatStore(operationSelectors.hasVisiblyRunningTopic);
  // A hidden tab has nothing to repaint, so polling the server for it would buy
  // nothing — and the sweep re-runs on the next visibility change anyway.
  const documentVisibility = useDocumentVisibility();
  const dropdownMenu = useTopicActionsDropdownMenu();
  const { sources } = useAgentTopicSources();
  const channelsEnabled = useChannelsEnabled();
  const refreshTopicList = useChatStore((s) => s.refreshTopicList);
  // Members keep asking the agent in its Channels without notifying this page.
  const refreshForChannels =
    expanded && documentVisibility !== 'hidden' && channelsEnabled && sources.includes('channel');
  // A Channel's change notice re-reads the list at once; the interval is the fallback.
  useRealtimeTopics(refreshForChannels ? CHANNELS : NO_TOPICS, () => refreshTopicList());
  // A Channel notice reaches its members only, and the owner sees runs of Channels they are not
  // in, so the idle interval stays even while push is live.
  useInterval(
    () => void refreshTopicList(),
    refreshForChannels ? CHANNEL_IDLE_REFRESH_MS : undefined,
  );
  const { isRevalidating } = useFetchChatTopics();
  // Rows mark the conversations with an open decision from the home page's feed.
  const isLogin = useUserStore(authSelectors.isLogin);
  const useFetchBriefs = useBriefStore((s) => s.useFetchBriefs);
  useFetchBriefs(isLogin);

  // Sweep on EVERY expand, not once per session. A latched watchdog missed every
  // run that leaked its terminal frame after it had already fired, and such a row
  // then spun and counted over a finished topic until a full reload.
  useEffect(() => {
    if (!expanded) return;

    void cleanupStaleRunningTopics();
  }, [cleanupStaleRunningTopics, expanded]);

  // Keep retiring whatever the server no longer backs for as long as a row still
  // reports itself running. The sweep returns before any server read when there
  // is no candidate, so this only runs while a row is stuck — or genuinely
  // mid-run. Serialized (never two sweeps in flight), paused while the document
  // is hidden, and backed off while a sweep retires nothing, so an ordinary long
  // run is not polled at the leak-hunting cadence.
  // A run notice settles its row at once; while they are live the sweep is a slower safety net
  // for the run whose terminal frame and notice were both lost.
  const sweeping = expanded && documentVisibility !== 'hidden' && hasVisiblyRunningTopic;
  useRealtimeTopics(sweeping ? ANY_RUN : NO_TOPICS, () => settleAllUnbackedTopicRuns());
  const sweepBase = liveRefreshInterval(
    useRealtimeTopicsStatus(ANY_RUN),
    STALE_RUNNING_TOPIC_SWEEP_INTERVAL,
    RUN_LIVE_REFRESH_MS,
  );
  useEffect(() => {
    if (!sweeping) return;

    let cancelled = false;
    let inFlight = false;
    let delay = sweepBase;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      timer = setTimeout(sweep, delay);
    };

    const sweep = async () => {
      if (cancelled || inFlight) return;

      inFlight = true;
      try {
        const settled = await settleAllUnbackedTopicRuns();
        // Retiring nothing means the run is alive: back off rather than keep
        // paying the per-topic detail read. Any settlement resets the cadence.
        delay =
          settled > 0
            ? sweepBase
            : Math.min(delay * 2, Math.max(sweepBase, STALE_RUNNING_TOPIC_SWEEP_MAX_INTERVAL));
      } catch (error) {
        console.error('[Topic] unbacked run sweep failed:', error);
      } finally {
        inFlight = false;
        if (!cancelled) schedule();
      }
    };

    void sweep();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [settleAllUnbackedTopicRuns, sweepBase, sweeping]);

  return (
    <AccordionItem value={itemKey}>
      <ContextMenuTrigger items={dropdownMenu}>
        <AccordionHeader>
          <AccordionTrigger style={sectionTriggerStyle}>
            <Flexbox horizontal align="center" gap={4}>
              <SectionTitle>{t('sidebar.title')}</SectionTitle>
              {topicCount > 0 && (
                <Text fontSize={11} type="secondary">
                  {topicCount}
                </Text>
              )}
              {isRevalidating && <Spin size="small" variant="network" />}
            </Flexbox>
          </AccordionTrigger>
          <div
            className={cx(
              'accordion-action',
              accordionStyles.action,
              accordionStyles.actionBorderless,
              // Touch has no hover to reveal these, and the arrow is the only
              // entry to the full topic page.
              isMobileSurface() && accordionStyles.actionAlwaysVisible,
            )}
          >
            <Flexbox horizontal align="center" gap={2}>
              <ViewAllAction />
              <ToggleGroups />
              <Filter />
              <Actions />
            </Flexbox>
          </div>
        </AccordionHeader>
      </ContextMenuTrigger>
      <AccordionPanel contentStyle={{ padding: 0 }}>
        <Suspense fallback={<SkeletonList />}>
          <Flexbox data-topic-list-root="" gap={1} paddingBlock={1}>
            <List />
          </Flexbox>
        </Suspense>
      </AccordionPanel>
    </AccordionItem>
  );
});

export default Topic;
