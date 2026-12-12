'use client';

import type { ChatContextContent, UIChatMessage } from '@lobechat/types';
import type { DropdownItem } from '@lobehub/ui';
import { Button, copyToClipboard, DropdownMenu, Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  CheckIcon,
  CopyIcon,
  EllipsisIcon,
  LanguagesIcon,
  ReplyIcon,
  SearchIcon,
  SparklesIcon,
} from 'lucide-react';
import { nanoid } from 'nanoid';
import type { CSSProperties, MouseEvent, PointerEvent, ReactNode } from 'react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import type { ChatInputEditor } from '@/features/ChatInput/hooks/useChatInputEditor';
import { buildMessageContextSelections } from '@/features/ChatInput/utils/contextSelections';
import { useAgentStore } from '@/store/agent';
import { chatConfigByIdSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { useFileStore } from '@/store/file';

import { contextSelectors, messageStateSelectors, useConversationStore } from '../../../store';
import { getRangeFirstLineRect, getSelectionToolbarPosition, getSurroundingText } from './helpers';
import { getPresetPrompt, getSelectionPresets, type SelectionPreset } from './presets';
import { getReplySenderName } from './replySender';

interface ActiveSelection {
  position: {
    left: number;
    top: number;
  };
  surrounding: string;
  text: string;
}

interface TextSelectionActionLayerProps {
  children: ReactNode;
  disabled?: boolean;
  message: UIChatMessage;
  messageId: string;
}

const styles = stylex.create({
  divider: {
    flex: 'none',
    width: '1px',
    height: '16px',
    marginInline: '2px',
    backgroundColor: cssVar.colorBorderSecondary,
  },
  presetBusy: {
    paddingBlock: '6px',
    paddingInline: '12px',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  root: { display: 'contents' },
  toolbar: {
    position: 'fixed',
    zIndex: 10000,
    transform: 'translate(-50%, -100%)',
    padding: '4px',
    borderWidth: '1px',
    borderStyle: 'solid',
    // Theme tokens, not the CSS light-dark function: the build rewrites it into
    // `--lightningcss-*` fallbacks that never resolve here, which left the border
    // two-toned and the background transparent.
    borderColor: cssVar.colorBorder,
    borderRadius: '999px',
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowSecondary,
  },
});

/** How long the Copy button reads "Copied" before it can be used again. */
const COPIED_FEEDBACK_MS = 1500;

const PRESET_ICONS = {
  explain: SparklesIcon,
  search: SearchIcon,
  translate: LanguagesIcon,
} satisfies Record<SelectionPreset, unknown>;

const TextSelectionActionLayer = memo<TextSelectionActionLayerProps>(
  ({ children, disabled, message, messageId }) => {
    const { i18n, t } = useTranslation('chat');
    const rootRef = useRef<HTMLDivElement | null>(null);
    const toolbarRef = useRef<HTMLDivElement | null>(null);
    const [activeSelection, setActiveSelection] = useState<ActiveSelection | null>(null);
    const [copied, setCopied] = useState(false);
    const presetMenuOpenRef = useRef(false);

    const composerTarget = useConversationStore((s) => s.composerTarget);
    const conversationEditor = useConversationStore((s) => s.editor as ChatInputEditor | null);
    const contextKey = useConversationStore((s) => messageMapKey(s.context));
    const conversationAgentId = useConversationStore(contextSelectors.agentId);
    const isGenerating = useConversationStore(messageStateSelectors.isAIGenerating);
    const sendMessage = useConversationStore((s) => s.sendMessage);
    const searchEnabled = useAgentStore(
      chatConfigByIdSelectors.isEnableSearchById(conversationAgentId || ''),
    );
    const setChatReplySelection = useFileStore((s) => s.setChatReplySelection);

    const hideToolbar = useCallback(() => {
      setActiveSelection(null);
      setCopied(false);
    }, []);

    const clearNativeSelection = useCallback(() => {
      window.getSelection()?.removeAllRanges();
      hideToolbar();
    }, [hideToolbar]);

    const updateSelection = useCallback(() => {
      if (disabled || !composerTarget.writable) {
        hideToolbar();
        return;
      }

      const root = rootRef.current;
      const selection = window.getSelection();
      if (!root || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
        hideToolbar();
        return;
      }

      const anchorNode = selection.anchorNode;
      const focusNode = selection.focusNode;
      if (!anchorNode || !focusNode || !root.contains(anchorNode) || !root.contains(focusNode)) {
        hideToolbar();
        return;
      }

      const text = selection.toString();
      if (!text.trim()) {
        hideToolbar();
        return;
      }

      const range = selection.getRangeAt(0);
      const rect = getRangeFirstLineRect(range);
      if (!rect) {
        hideToolbar();
        return;
      }

      const surrounding = getSurroundingText(range, root);
      setActiveSelection((previous) => {
        if (previous?.text !== text) setCopied(false);
        return {
          position: getSelectionToolbarPosition(rect, window.innerWidth),
          surrounding,
          text,
        };
      });
    }, [composerTarget.writable, disabled, hideToolbar]);

    const scheduleSelectionUpdate = useCallback(() => {
      window.setTimeout(updateSelection, 0);
    }, [updateSelection]);

    // Touch selection has the platform's own callout; a second toolbar would fight it.
    const handlePointerUp = useCallback(
      (event: PointerEvent<HTMLDivElement>) => {
        if (event.pointerType === 'touch') return;
        scheduleSelectionUpdate();
      },
      [scheduleSelectionUpdate],
    );

    useEffect(() => {
      if (!activeSelection) return;

      const handlePointerDown = (event: globalThis.PointerEvent) => {
        const target = event.target;
        if (!(target instanceof Node)) return;
        if (toolbarRef.current?.contains(target) || rootRef.current?.contains(target)) return;
        // The preset menu renders in its own portal, outside the toolbar.
        if (presetMenuOpenRef.current) return;

        hideToolbar();
      };

      // Escape closes only the toolbar, and only while it is showing.
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        hideToolbar();
      };

      window.addEventListener('pointerdown', handlePointerDown, true);
      window.addEventListener('keydown', handleKeyDown, true);
      window.addEventListener('resize', hideToolbar);
      window.addEventListener('scroll', hideToolbar, true);

      return () => {
        window.removeEventListener('pointerdown', handlePointerDown, true);
        window.removeEventListener('keydown', handleKeyDown, true);
        window.removeEventListener('resize', hideToolbar);
        window.removeEventListener('scroll', hideToolbar, true);
      };
    }, [activeSelection, hideToolbar]);

    const buildReplyContext = useCallback((): ChatContextContent | undefined => {
      const text = activeSelection?.text.trim();
      if (!text) return;

      return {
        content: text,
        id: nanoid(),
        messageId,
        senderName: getReplySenderName(message, conversationAgentId, t('sender.unknownMember')),
        source: 'message',
        surrounding: activeSelection?.surrounding,
        type: 'text',
      };
    }, [activeSelection, conversationAgentId, message, messageId, t]);

    const handleReply = useCallback(() => {
      const reply = buildReplyContext();
      if (!reply || !composerTarget.writable) return;

      setChatReplySelection({ contextKey, selection: reply });
      (conversationEditor ?? useChatStore.getState().mainInputEditor)?.focus();
      clearNativeSelection();
    }, [
      buildReplyContext,
      clearNativeSelection,
      composerTarget.writable,
      contextKey,
      conversationEditor,
      setChatReplySelection,
    ]);

    // A preset is its own turn: it neither reads nor clears what the user is drafting.
    const runPreset = useCallback(
      (preset: SelectionPreset) => {
        const reply = buildReplyContext();
        if (!reply || isGenerating) return;

        const { contextSelections } = buildMessageContextSelections([reply]);
        void sendMessage({
          contextSelections,
          message: getPresetPrompt(preset, t, i18n.language),
          preserveComposer: true,
        });
        clearNativeSelection();
      },
      [buildReplyContext, clearNativeSelection, i18n.language, isGenerating, sendMessage, t],
    );

    const presetItems = useMemo<DropdownItem[]>(
      () =>
        getSelectionPresets(searchEnabled).map((preset) => ({
          disabled: isGenerating,
          icon: PRESET_ICONS[preset],
          key: preset,
          label: t(`textSelection.${preset}`),
          onClick: () => runPreset(preset),
        })),
      [isGenerating, runPreset, searchEnabled, t],
    );

    const handlePresetMenuOpenChange = useCallback((open: boolean) => {
      presetMenuOpenRef.current = open;
    }, []);

    const handleCopy = useCallback(async () => {
      const text = activeSelection?.text;
      if (!text) return;

      await copyToClipboard(text.trim());
      setCopied(true);
    }, [activeSelection?.text]);

    useEffect(() => {
      if (!copied) return;
      const timer = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
      return () => window.clearTimeout(timer);
    }, [copied]);

    const handleToolbarPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
    }, []);

    // Keeps the message selection while Reply or Copy is pressed. The menu trigger is
    // left alone: it opens on this mousedown, and without the focus it brings the menu
    // takes focus as if opened by keyboard and draws a focus ring.
    const handleToolbarMouseDown = useCallback((event: MouseEvent<HTMLDivElement>) => {
      if (event.target instanceof Element && event.target.closest('[aria-haspopup]')) return;
      event.preventDefault();
    }, []);

    const toolbarStyle = activeSelection
      ? ({
          left: activeSelection.position.left,
          top: activeSelection.position.top,
        } satisfies CSSProperties)
      : undefined;

    return (
      <div
        {...stylex.props(styles.root)}
        ref={rootRef}
        onKeyUp={scheduleSelectionUpdate}
        onPointerUp={handlePointerUp}
      >
        {children}
        {activeSelection &&
          createPortal(
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(styles.toolbar).className}
              gap={2}
              ref={toolbarRef}
              style={toolbarStyle}
              onMouseDown={handleToolbarMouseDown}
              onPointerDown={handleToolbarPointerDown}
            >
              <Button
                icon={<ReplyIcon size="1em" />}
                shape={'round'}
                size={'small'}
                variant={'ghost'}
                onClick={handleReply}
              >
                {t('textSelection.reply')}
              </Button>
              <Button
                icon={copied ? <CheckIcon size="1em" /> : <CopyIcon size="1em" />}
                shape={'round'}
                size={'small'}
                variant={'ghost'}
                onClick={handleCopy}
              >
                {t(copied ? 'textSelection.copied' : 'textSelection.copy')}
              </Button>
              <span {...stylex.props(styles.divider)} />
              <DropdownMenu
                items={presetItems}
                placement={'bottomRight'}
                footer={
                  isGenerating ? (
                    <div {...stylex.props(styles.presetBusy)}>{t('textSelection.presetBusy')}</div>
                  ) : undefined
                }
                onOpenChange={handlePresetMenuOpenChange}
              >
                <Button
                  aria-label={t('textSelection.more')}
                  icon={<EllipsisIcon size="1em" />}
                  shape={'round'}
                  size={'small'}
                  title={t('textSelection.more')}
                  variant={'ghost'}
                />
              </DropdownMenu>
            </Flexbox>,
            document.body,
          )}
      </div>
    );
  },
);

TextSelectionActionLayer.displayName = 'TextSelectionActionLayer';

export default TextSelectionActionLayer;
