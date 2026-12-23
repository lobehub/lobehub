'use client';

import { TOPIC_MESSAGE_SEARCH_LIMIT } from '@lobechat/const';
import type { TopicMessageSearchMatch } from '@lobechat/types';
import { ActionIcon, Button, Center, Empty, Flexbox, Icon, Input } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useDebounce } from 'ahooks';
import dayjs from 'dayjs';
import { ChevronDownIcon, ChevronUpIcon, SearchIcon } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { SkeletonList } from '@/components/Skeleton/NavPanel/List';
import { ICON_SIZE } from '@/const/iconSize';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useGlobalStore } from '@/store/global';
import { sidebarRow } from '@/styles/density.stylex';

import {
  consumeSearchRevealHandoff,
  setTopicSearchPaneActive,
  subscribeSearchRevealHandoff,
} from '../../utils/searchRevealHandoff';
import { splitHighlightSegments } from './highlightSegments';
import { TOPIC_SEARCH_HIGHLIGHT_SHEET } from './highlightSheet';
import { useConversationHighlight } from './useConversationHighlight';
import { useMatchNavigation } from './useMatchNavigation';
import { useTopicSearch } from './useTopicSearch';

const SEARCH_DEBOUNCE_MS = 250;

const styles = stylex.create({
  header: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    height: sidebarRow.toolbarHeight,
    paddingInlineStart: sidebarRow.toolbarPaddingInlineStart,
    paddingInlineEnd: sidebarRow.toolbarPaddingInlineEnd,
  },
  item: {
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    paddingBlock: 5,
    paddingInline: sidebarRow.paddingInline,
    borderRadius: sidebarRow.radius,
    backgroundColor: {
      ':hover': cssVar.colorFillTertiary,
      'default': 'transparent',
    },
  },
  itemActive: {
    backgroundColor: {
      ':hover': cssVar.colorFillSecondary,
      'default': cssVar.colorFillSecondary,
    },
  },
  list: {
    flex: '1',
    minHeight: 0,
    overflowY: 'auto',
    paddingBlockStart: sidebarRow.paneBlockStart,
    paddingBlockEnd: sidebarRow.paneBlockEnd,
    paddingInline: sidebarRow.paneInline,
  },
  listNote: {
    paddingBlock: 4,
    paddingInline: sidebarRow.paddingInline,
    color: cssVar.colorTextTertiary,
    fontSize: sidebarRow.metaFontSize,
    lineHeight: '18px',
  },
  mark: {
    backgroundColor: cssVar.colorWarningBgHover,
    borderRadius: 2,
    color: cssVar.colorText,
  },
  meta: {
    color: cssVar.colorTextTertiary,
    fontSize: sidebarRow.metaFontSize,
    fontVariantNumeric: 'tabular-nums',
    lineHeight: '18px',
  },
  position: {
    color: cssVar.colorTextTertiary,
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  snippet: {
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
    display: '-webkit-box',
    overflow: 'hidden',
    color: cssVar.colorText,
    fontSize: sidebarRow.textFontSize,
    lineHeight: sidebarRow.textLineHeight,
    overflowWrap: 'anywhere',
  },
});

interface MatchItemProps {
  active: boolean;
  keyword: string;
  label: string;
  match: TopicMessageSearchMatch;
  onSelect: (id: string) => void;
}

const MatchItem = memo<MatchItemProps>(({ active, keyword, label, match, onSelect }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  return (
    <div
      aria-selected={active}
      ref={ref}
      role={'option'}
      {...stylex.props(styles.item, active && styles.itemActive)}
      onClick={() => onSelect(match.id)}
    >
      <Flexbox horizontal gap={8} justify={'space-between'} {...stylex.props(styles.meta)}>
        <span>{label}</span>
        <span>{dayjs(match.createdAt).format('MM-DD HH:mm')}</span>
      </Flexbox>
      <div {...stylex.props(styles.snippet)}>
        {splitHighlightSegments(match.snippet, keyword).map((segment, index) =>
          segment.match ? (
            <mark key={index} {...stylex.props(styles.mark)}>
              {segment.text}
            </mark>
          ) : (
            segment.text
          ),
        )}
      </div>
    </div>
  );
});

MatchItem.displayName = 'TopicSearchMatchItem';

interface TopicSearchPaneProps {
  /** The pane is on screen: focus the input and paint matches into the conversation. */
  active: boolean;
  topicId: string;
}

/** Find-in-topic: searches the topic's whole history and jumps to a match in the conversation. */
export const TopicSearchPane = memo<TopicSearchPaneProps>(({ active, topicId }) => {
  const { t } = useTranslation('chat');
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const keyword = useDebounce(value, { wait: SEARCH_DEBOUNCE_MS }).trim();
  const { failed, isSearching, matches, retry } = useTopicSearch(topicId, keyword);
  const matchIds = useMemo(() => matches.map((match) => match.id), [matches]);
  const { activeId, activeIndex, select, step } = useMatchNavigation(matchIds);
  const agentName = useAgentStore(agentSelectors.currentAgentDisplayName);
  const focusRequest = useGlobalStore((s) =>
    s.status.workingSidebarTabRequest?.tab === 'search'
      ? s.status.workingSidebarTabRequest.nonce
      : undefined,
  );

  const [pendingHandoff, setPendingHandoff] = useState<{
    keyword: string;
    messageId?: string;
    openTopicSearch?: boolean;
  }>();

  useConversationHighlight({ activeMessageId: activeId, enabled: active, keyword });

  useEffect(() => {
    if (!active) return;
    setTopicSearchPaneActive(topicId, true);
    return () => setTopicSearchPaneActive(topicId, false);
  }, [active, topicId]);

  // Consume unified-search handoffs targeted at this topic to prefill and jump.
  useEffect(() => {
    const consume = () => {
      const handoff = consumeSearchRevealHandoff(topicId, (entry) =>
        Boolean(entry.openTopicSearch),
      );
      if (!handoff) return;
      setValue(handoff.query);
      setPendingHandoff({
        keyword: handoff.query.trim(),
        messageId: handoff.messageId,
        openTopicSearch: handoff.openTopicSearch,
      });
    };
    consume();
    return subscribeSearchRevealHandoff((updatedTopicId) => {
      if (updatedTopicId === topicId) consume();
    });
  }, [topicId]);

  useEffect(() => {
    if (!pendingHandoff || isSearching || keyword !== pendingHandoff.keyword) return;
    if (matches.length === 0) {
      setPendingHandoff(undefined);
      return;
    }
    const targetId =
      pendingHandoff.messageId && matches.some((m) => m.id === pendingHandoff.messageId)
        ? pendingHandoff.messageId
        : matches[0]?.id;
    if (targetId) select(targetId);
    setPendingHandoff(undefined);
  }, [isSearching, keyword, matches, pendingHandoff, select]);

  // Mod+F lands here: focus and select, so typing replaces the last keyword.
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => clearTimeout(timer);
  }, [active, focusRequest]);

  const roleLabel = (role: string) =>
    role === 'user'
      ? t('workingPanel.search.role.user')
      : agentName || t('workingPanel.search.role.assistant');

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') step(event.shiftKey ? -1 : 1);
    else if (event.key === 'ArrowDown') step(1);
    else if (event.key === 'ArrowUp') step(-1);
    else if (event.key === 'Escape' && value) setValue('');
    else return;

    event.preventDefault();
    event.stopPropagation();
  };

  const renderBody = () => {
    if (!keyword)
      return (
        <Center paddingBlock={24}>
          <Empty description={t('workingPanel.search.hint')} icon={SearchIcon} />
        </Center>
      );
    if (failed)
      return (
        <AsyncError
          align={'start'}
          title={t('workingPanel.search.error')}
          variant={'inline'}
          action={
            <Button size={'small'} variant={'ghost'} onClick={retry}>
              {t('workingPanel.search.retry')}
            </Button>
          }
        />
      );
    if (isSearching && matches.length === 0) return <SkeletonList compact rows={4} />;
    if (matches.length === 0)
      return (
        <Center paddingBlock={24}>
          <Empty description={t('workingPanel.search.empty', { keyword })} icon={SearchIcon} />
        </Center>
      );

    return (
      <Flexbox gap={1} role={'listbox'}>
        <div {...stylex.props(styles.listNote)}>
          {t('workingPanel.search.resultCount', { count: matches.length })}
        </div>
        {matches.map((match) => (
          <MatchItem
            active={match.id === activeId}
            key={match.id}
            keyword={keyword}
            label={roleLabel(match.role)}
            match={match}
            onSelect={select}
          />
        ))}
        {matches.length >= TOPIC_MESSAGE_SEARCH_LIMIT && (
          <div {...stylex.props(styles.listNote)}>
            {t('workingPanel.search.limitReached', { count: TOPIC_MESSAGE_SEARCH_LIMIT })}
          </div>
        )}
      </Flexbox>
    );
  };

  return (
    <Flexbox flex={1} style={{ minHeight: 0 }}>
      <style href={'lobe-topic-search-highlight'} precedence={'default'}>
        {TOPIC_SEARCH_HIGHLIGHT_SHEET}
      </style>
      <div {...stylex.props(styles.header)}>
        <Input
          placeholder={t('workingPanel.search.placeholder')}
          prefix={<Icon icon={SearchIcon} size={ICON_SIZE.xs} />}
          ref={inputRef}
          size={'small'}
          style={{ flex: 1, minWidth: 0 }}
          value={value}
          suffix={
            <Flexbox horizontal align={'center'} gap={2}>
              {matches.length > 0 && (
                <span {...stylex.props(styles.position)}>
                  {activeIndex + 1}/{matches.length}
                </span>
              )}
              <ActionIcon
                disabled={matches.length === 0}
                icon={ChevronUpIcon}
                size={'small'}
                title={t('workingPanel.search.prev')}
                onClick={() => step(-1)}
              />
              <ActionIcon
                disabled={matches.length === 0}
                icon={ChevronDownIcon}
                size={'small'}
                title={t('workingPanel.search.next')}
                onClick={() => step(1)}
              />
            </Flexbox>
          }
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>
      <div {...stylex.props(styles.list)}>{renderBody()}</div>
    </Flexbox>
  );
});

TopicSearchPane.displayName = 'TopicSearchPane';
