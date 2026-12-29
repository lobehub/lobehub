'use client';

import { HotkeyEnum } from '@lobechat/const/hotkeys';
import { useDebounce } from 'ahooks';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useHotkeyById } from '@/hooks/useHotkeys/useHotkeyById';
import { isElementInertOrObscured } from '@/utils/findInDom';

import { VLIST_CLASS_NAME } from '../ChatList/constants';
import TopicFindBar from './TopicFindBar';
import { useConversationHighlight } from './useConversationHighlight';
import { useMatchNavigation } from './useMatchNavigation';
import { useTopicSearch } from './useTopicSearch';

const SEARCH_DEBOUNCE_MS = 250;

interface TopicFindProps {
  onOpenChange?: (open: boolean) => void;
  topicId: string;
}

/**
 * Replaces the browser's find inside a conversation, which cannot see the
 * virtualized message list or folded steps: searches the topic's whole history
 * on the server and renders a compact floating bar at the top-right.
 */
export const TopicFind = memo<TopicFindProps>(({ onOpenChange, topicId }) => {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [focusRequest, setFocusRequest] = useState(0);
  const keyword = useDebounce(value, { wait: SEARCH_DEBOUNCE_MS }).trim();
  const { failed, isSearching, matches, retry } = useTopicSearch(
    open ? topicId : undefined,
    open ? keyword : '',
  );
  const matchIds = useMemo(() => matches.map((match) => match.id), [matches]);
  const { activeId, activeIndex, select, step } = useMatchNavigation(matchIds);
  const autoSelectedKeywordRef = useRef<string | undefined>(undefined);

  useConversationHighlight({ activeMessageId: activeId, enabled: open, keyword });

  useEffect(() => {
    onOpenChange?.(open);
  }, [onOpenChange, open]);

  useEffect(() => () => onOpenChange?.(false), [onOpenChange]);

  // Jump to the first match once each newly settled keyword returns hits;
  // revalidations or stepping never snap back.
  useEffect(() => {
    if (!open || !keyword || isSearching || failed) return;
    if (autoSelectedKeywordRef.current === keyword) return;
    autoSelectedKeywordRef.current = keyword;
    if (matches[0]) select(matches[0].id);
  }, [failed, isSearching, keyword, matches, open, select]);

  const handleChange = useCallback((next: string) => {
    autoSelectedKeywordRef.current = undefined;
    setValue(next);
  }, []);

  const openFind = useCallback(() => {
    setOpen(true);
    setFocusRequest((nonce) => nonce + 1);
  }, []);

  // Like a browser's find bar, closing keeps the keyword for the next Mod+F.
  const closeFind = useCallback(() => {
    setOpen(false);
  }, []);

  const handleFindHotkey = useCallback(() => {
    const list = document.querySelector(`.${VLIST_CLASS_NAME}`);
    if (isElementInertOrObscured(list instanceof HTMLElement ? list : null)) return;
    openFind();
  }, [openFind]);

  useHotkeyById(HotkeyEnum.FindInTopic, handleFindHotkey, {
    enableOnContentEditable: true,
    enabled: true,
  });

  if (!open) return null;

  return (
    <TopicFindBar
      activeIndex={activeIndex}
      count={matches.length}
      failed={failed}
      focusRequest={focusRequest}
      isSearching={isSearching}
      settledKeyword={keyword}
      value={value}
      onChange={handleChange}
      onClose={closeFind}
      onRetry={retry}
      onStep={step}
    />
  );
});

TopicFind.displayName = 'TopicFind';
