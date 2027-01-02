'use client';

import { ActionIcon, cssVar as lobeCssVar, Flexbox, Icon, Input } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { memo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

import { handlePageFindKeyDown } from './findKeys';
import { PAGE_FIND_HIGHLIGHT } from './usePageFind';

// `::highlight()` is a document-level pseudo-element, so it cannot be a scoped
// StyleX rule. React hoists and dedupes this sheet by its `href`.
// `colorShadow` resolves to `#000` in both light and dark modes (matching
// TopicFind/highlightSheet.ts) so matches stay readable in either theme.
const HIGHLIGHT_SHEET = `
::highlight(${PAGE_FIND_HIGHLIGHT.all}) { background-color: ${lobeCssVar.yellow8}; color: ${lobeCssVar.colorShadow}; }
::highlight(${PAGE_FIND_HIGHLIGHT.active}) { background-color: ${lobeCssVar.colorWarning}; color: ${lobeCssVar.colorShadow}; }
`;

const styles = stylex.create({
  bar: {
    backgroundColor: cssVar.colorBgElevated,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    boxShadow: cssVar.boxShadowSecondary,
    insetBlockStart: 8,
    insetInlineEnd: 16,
    padding: 6,
    position: 'absolute',
    width: 'min(360px, calc(100% - 32px))',
    zIndex: 20,
  },
  position: {
    color: cssVar.colorTextTertiary,
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
});

interface PageFindBarProps {
  activeIndex: number;
  count: number;
  /** Bumped by every Mod+F / menu click, so a repeat open re-selects the keyword. */
  focusRequest: number;
  onChange: (value: string) => void;
  onClose: () => void;
  onStep: (delta: 1 | -1) => void;
  /** The debounced keyword: "no results" only appears once it has settled. */
  settledKeyword: string;
  value: string;
}

const PageFindBar = memo<PageFindBarProps>(
  ({ activeIndex, count, focusRequest, onChange, onClose, onStep, settledKeyword, value }) => {
    const { t } = useTranslation('file');
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
      return () => clearTimeout(timer);
    }, [focusRequest]);

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      handlePageFindKeyDown(event, { onClose, onStep });
    };

    const showPosition = !!settledKeyword && settledKeyword === value.trim();

    return (
      <div {...stylex.props(styles.bar)} data-testid={'page-find-bar'} role={'search'}>
        <style href={'lobe-page-find-highlight'} precedence={'default'}>
          {HIGHLIGHT_SHEET}
        </style>
        <Input
          aria-label={t('pageEditor.find.placeholder')}
          placeholder={t('pageEditor.find.placeholder')}
          prefix={<Icon icon={SearchIcon} size={ICON_SIZE.xs} />}
          ref={inputRef}
          size={'small'}
          value={value}
          variant={'borderless'}
          suffix={
            <Flexbox horizontal align={'center'} gap={2}>
              {showPosition && (
                <span aria-live={'polite'} {...stylex.props(styles.position)}>
                  {count > 0
                    ? t('pageEditor.find.position', { current: activeIndex + 1, total: count })
                    : t('pageEditor.find.empty')}
                </span>
              )}
              <ActionIcon
                disabled={count === 0}
                icon={ChevronUpIcon}
                size={'small'}
                title={t('pageEditor.find.prev')}
                onClick={() => onStep(-1)}
              />
              <ActionIcon
                disabled={count === 0}
                icon={ChevronDownIcon}
                size={'small'}
                title={t('pageEditor.find.next')}
                onClick={() => onStep(1)}
              />
              <ActionIcon
                icon={XIcon}
                size={'small'}
                title={t('pageEditor.find.close')}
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

PageFindBar.displayName = 'PageFindBar';

export default PageFindBar;
