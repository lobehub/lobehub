'use client';

import { HotkeyEnum, HotkeyScopeEnum } from '@lobechat/const/hotkeys';
import type { IEditor } from '@lobehub/editor';
import { useDebounce } from 'ahooks';
import type { RefObject } from 'react';
import { useCallback, useState } from 'react';

import { useHotkeyById } from '@/hooks/useHotkeys/useHotkeyById';
import { isElementInertOrObscured } from '@/utils/findInDom';

import PageFindBar from './PageFindBar';
import { usePageFind } from './usePageFind';

export { PageFindContext, useOpenPageFind } from './context';

// Matching walks the rendered DOM with no network request: a short debounce
// keeps rapid keystrokes from repainting the whole body on every character.
const FIND_DEBOUNCE_MS = 120;
const MAX_SELECTED_KEYWORD_LENGTH = 120;

/**
 * Seed the find input from a short single-line selection inside the page body,
 * matching standard browser/editor find behavior.
 */
export const extractSelectedKeyword = (bodyRoot: HTMLElement | null): string | null => {
  if (!bodyRoot || typeof window === 'undefined') return null;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return null;

  const { anchorNode, focusNode } = selection;
  if (!anchorNode || !focusNode) return null;
  if (!bodyRoot.contains(anchorNode) || !bodyRoot.contains(focusNode)) return null;

  // Strip Lexical's U+FEFF sentinels around inline code so dragging across code
  // nodes seeds a clean keyword that users can read and backspace normally.
  const text = selection.toString().replaceAll('\uFEFF', '').trim();
  if (!text || /[\r\n]/.test(text) || text.length > MAX_SELECTED_KEYWORD_LENGTH) return null;
  return text;
};

interface UsePageFindBarOptions {
  disabled?: boolean;
  documentId?: string;
  editor?: IEditor;
  hostRef: RefObject<HTMLElement | null>;
  scrollContainerRef: RefObject<HTMLElement | null>;
}

/**
 * Find in the open PageEditor body. Mod+F reuses `HotkeyEnum.FindInTopic` so
 * topic, task, and page find share one rebindable shortcut without conflicts.
 */
export const usePageFindBar = ({
  disabled = false,
  documentId,
  editor,
  hostRef,
  scrollContainerRef,
}: UsePageFindBarOptions) => {
  // Callback ref stored in state so document/editor remounts restart the search.
  const [bodyRoot, setBodyRoot] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [focusRequest, setFocusRequest] = useState(0);
  const [prevScope, setPrevScope] = useState({ disabled, documentId });
  const keyword = useDebounce(value, { wait: FIND_DEBOUNCE_MS }).trim();

  // ResourceManager swaps `pageId` on a mounted PageEditor without remounting;
  // reset synchronously during render so the previous page's overlay never lingers.
  if (prevScope.disabled !== disabled || prevScope.documentId !== documentId) {
    setPrevScope({ disabled, documentId });
    if (open && (prevScope.documentId !== documentId || disabled)) {
      setOpen(false);
    }
  }

  const { activeIndex, count, step } = usePageFind({
    editor,
    enabled: open && !disabled,
    keyword,
    root: bodyRoot,
    scrollContainerRef,
  });

  const openFind = useCallback(() => {
    if (disabled) return;
    const selected = extractSelectedKeyword(bodyRoot);
    if (selected) setValue(selected);
    setOpen(true);
    setFocusRequest((nonce) => nonce + 1);
  }, [bodyRoot, disabled]);

  // Like a browser's find bar, closing keeps the last keyword for the next Mod+F.
  const closeFind = useCallback(() => setOpen(false), []);

  const handleFindHotkey = useCallback(() => {
    if (disabled || isElementInertOrObscured(hostRef.current)) return;
    openFind();
  }, [disabled, hostRef, openFind]);

  useHotkeyById(HotkeyEnum.FindInTopic, handleFindHotkey, {
    enableOnContentEditable: true,
    enabled: !disabled,
    scopes: [HotkeyScopeEnum.Files],
  });

  const bar =
    open && !disabled ? (
      <PageFindBar
        activeIndex={activeIndex}
        count={count}
        focusRequest={focusRequest}
        settledKeyword={keyword}
        value={value}
        onChange={setValue}
        onClose={closeFind}
        onStep={step}
      />
    ) : null;

  return { bar, bodyRootRef: setBodyRoot, openFind };
};
