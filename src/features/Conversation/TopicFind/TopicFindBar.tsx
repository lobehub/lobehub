'use client';

import { ActionIcon, Button, Flexbox, Icon, Input } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon, ChevronUpIcon, Loader2Icon, SearchIcon, XIcon } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { memo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

import { resolveTopicFindKey } from './findKeys';
import { TOPIC_SEARCH_HIGHLIGHT_SHEET } from './highlightSheet';
import { resolveTopicFindBarState } from './topicFindState';

const styles = stylex.create({
  bar: {
    backgroundColor: cssVar.colorBgElevated,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    boxShadow: cssVar.boxShadowSecondary,
    insetBlockStart: {
      '@container agent-chat-layout (min-width: 1200px)': 52,
      'default': 8,
    },
    insetInlineEnd: 16,
    paddingBlock: 6,
    paddingInline: 6,
    position: 'absolute',
    width: 'min(360px, calc(100% - 32px))',
    zIndex: 10,
  },
  position: {
    width: '100%',
    textAlign: 'center',
    lineHeight: '24px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    color: cssVar.colorTextTertiary,
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
});

interface TopicFindBarProps {
  activeIndex: number;
  count: number;
  failed: boolean;
  /** Bumped by every Mod+F press so a repeat press re-selects the keyword. */
  focusRequest: number;
  isSearching: boolean;
  onChange: (value: string) => void;
  onClose: () => void;
  onRetry: () => void;
  onStep: (delta: 1 | -1) => void;
  /** The debounced keyword: "no results" only shows once it has settled. */
  settledKeyword: string;
  value: string;
}

/** Floating find-in-topic bar matching TaskFindBar without opening the right sidebar. */
const TopicFindBar = memo<TopicFindBarProps>(
  ({
    activeIndex,
    count,
    failed,
    focusRequest,
    isSearching,
    onChange,
    onClose,
    onRetry,
    onStep,
    settledKeyword,
    value,
  }) => {
    const { t } = useTranslation('chat');
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
      return () => clearTimeout(timer);
    }, [focusRequest]);

    const { canStep, status } = resolveTopicFindBarState({
      activeIndex,
      count,
      failed,
      isSearching,
      settledKeyword,
      value,
    });

    const statusLabel =
      status.kind === 'matches'
        ? status.label
        : status.kind === 'empty'
          ? t('workingPanel.search.noResults')
          : undefined;

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      const action = resolveTopicFindKey(event.key, event.shiftKey);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === 'close') onClose();
      else if (canStep) onStep(action === 'next' ? 1 : -1);
    };

    return (
      <div {...stylex.props(styles.bar)} data-testid={'topic-find-bar'} role={'search'}>
        <style href={'lobe-topic-search-highlight'} precedence={'default'}>
          {TOPIC_SEARCH_HIGHLIGHT_SHEET}
        </style>
        <Input
          aria-label={t('workingPanel.search.placeholder')}
          placeholder={t('workingPanel.search.placeholder')}
          prefix={<Icon icon={SearchIcon} size={ICON_SIZE.xs} />}
          ref={inputRef}
          size={'small'}
          value={value}
          variant={'borderless'}
          suffix={
            <Flexbox horizontal align={'center'} gap={2}>
              <Flexbox horizontal align="center" flex="none" justify="center" width={72}>
                {status.kind === 'error' ? (
                  <Button
                    size={'small'}
                    title={t('workingPanel.search.error')}
                    variant={'ghost'}
                    onClick={onRetry}
                  >
                    {t('workingPanel.search.retry')}
                  </Button>
                ) : (
                  <span aria-live="polite" title={statusLabel} {...stylex.props(styles.position)}>
                    {status.kind === 'searching' ? (
                      <Icon spin icon={Loader2Icon} size={ICON_SIZE.xs} />
                    ) : (
                      statusLabel
                    )}
                  </span>
                )}
              </Flexbox>
              <ActionIcon
                disabled={!canStep}
                icon={ChevronUpIcon}
                size={'small'}
                title={t('workingPanel.search.prev')}
                onClick={() => onStep(-1)}
              />
              <ActionIcon
                disabled={!canStep}
                icon={ChevronDownIcon}
                size={'small'}
                title={t('workingPanel.search.next')}
                onClick={() => onStep(1)}
              />
              <ActionIcon
                icon={XIcon}
                size={'small'}
                title={t('workingPanel.search.close')}
                onClick={onClose}
              />
            </Flexbox>
          }
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>
    );
  },
);

TopicFindBar.displayName = 'TopicFindBar';

export default TopicFindBar;
