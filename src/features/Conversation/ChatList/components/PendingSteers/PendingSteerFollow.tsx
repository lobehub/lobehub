'use client';

import { memo, useEffect, useRef } from 'react';

import { useQueueView } from '../../../hooks/useQueueView';
import { useConversationStore } from '../../../store';

/** A follow-up older than this was not just sent here (e.g. restored after a reload). */
const JUST_SENT_MS = 3000;

/**
 * Bring a follow-up into view when it is sent, like any sent message: a reader
 * who scrolled up would otherwise not see where it went. Outside the virtual
 * list, whose last row may not be mounted then.
 */
const PendingSteerFollow = memo(() => {
  const newest = useQueueView().pending.at(-1)?.message.createdAt ?? 0;
  const setScrollState = useConversationStore((s) => s.setScrollState);
  const scrollToBottom = useConversationStore((s) => s.scrollToBottom);
  const seenRef = useRef(newest);

  useEffect(() => {
    const isNew = newest > seenRef.current;
    seenRef.current = Math.max(seenRef.current, newest);
    if (!isNew || Date.now() - newest > JUST_SENT_MS) return;

    setScrollState({ autoScrollDetached: false });
    scrollToBottom(false);
  }, [newest, scrollToBottom, setScrollState]);

  return null;
});

PendingSteerFollow.displayName = 'PendingSteerFollow';

export default PendingSteerFollow;
