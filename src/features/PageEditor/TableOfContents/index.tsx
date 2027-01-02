'use client';

import type { IEditor, TocItem } from '@lobehub/editor';
import { flattenTocTree, useToc } from '@lobehub/editor';
import { Icon, Input } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { SearchIcon } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import * as m from 'motion/react-m';
import type { RefObject } from 'react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useDensity } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

import { filterHeadings, FULL_RAIL_MAX, railRange } from './outline';

/** A heading counts as "being read" once it scrolls within this distance of the pane top. */
const ACTIVE_THRESHOLD = 96;
const SCROLL_MARGIN = 24;
const MIN_HEADINGS = 2;
const MAX_DEPTH = 3;
// Kept tight to the pane edge: the strip the rail takes is width wide tables lose.
const RAIL_INSET = 4;
const RAIL_PADDING_INLINE = 4;
// The panel grows out of the rail and folds back into it.
const PANEL_COLLAPSED_SCALE = 0.9;
const PANEL_SPRING = { damping: 30, stiffness: 320, type: 'spring' } as const;
// Masks read only alpha: an opaque stop keeps the line, a transparent one fades it.
const RAIL_FADE =
  'linear-gradient(to bottom, transparent, black 24px, black calc(100% - 24px), transparent)';
const RAIL_FADE_TOP = 'linear-gradient(to bottom, transparent, black 24px)';
const RAIL_FADE_BOTTOM = 'linear-gradient(to top, transparent, black 24px)';

const prefersReducedMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

const styles = stylex.create({
  container: {
    alignItems: 'flex-end',
    // PageEditor drops the table gutter at the same breakpoint.
    display: { 'default': 'flex', '@media (max-width: 1024px)': 'none' },
    flexDirection: 'column',
    // Vertically centered on the right edge, like Notion's outline rail.
    insetBlockStart: '50%',
    insetInlineEnd: RAIL_INSET,
    position: 'absolute',
    transform: 'translateY(-50%)',
    zIndex: 10,
  },
  counter: {
    alignItems: 'center',
    color: cssVar.colorTextTertiary,
    display: 'flex',
    flexDirection: 'column',
    fontSize: 10,
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1.2,
    paddingInline: RAIL_PADDING_INLINE,
  },
  counterActive: {
    color: cssVar.colorTextSecondary,
  },
  empty: {
    color: cssVar.colorTextTertiary,
    fontSize: 12,
    paddingBlock: densityTokens['--lobe-density-space-xs'],
    paddingInline: 8,
  },
  item: {
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    borderRadius: 6,
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    cursor: 'pointer',
    fontSize: 13,
    lineHeight: 1.4,
    overflow: 'hidden',
    paddingBlock: densityTokens['--lobe-density-space2xs'],
    paddingInlineEnd: 8,
    textOverflow: 'ellipsis',
    transition: 'background-color 0.15s',
    whiteSpace: 'nowrap',
    width: '100%',
  },
  itemIndent: (indent: number) => ({ paddingInlineStart: indent }),
  itemActive: {
    color: { 'default': cssVar.colorPrimary, ':hover': cssVar.colorPrimary },
    fontWeight: 500,
  },
  line: {
    backgroundColor: cssVar.colorFill,
    borderRadius: 1,
    height: 2,
    transition: 'background-color 0.15s',
  },
  lineWidth: (width: number) => ({ width }),
  lineActive: {
    backgroundColor: cssVar.colorText,
  },
  lines: {
    alignItems: 'flex-end',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    paddingBlock: 8,
    paddingInline: RAIL_PADDING_INLINE,
  },
  linesFade: (mask: string) => ({ maskImage: mask, WebkitMaskImage: mask }),
  panel: {
    backgroundColor: cssVar.colorBgElevated,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 10,
    borderStyle: 'solid',
    borderWidth: 1,
    boxShadow: cssVar.boxShadowSecondary,
    insetBlockStart: '50%',
    insetInlineEnd: 0,
    maxHeight: 'min(480px, 60vh)',
    overflowY: 'auto',
    padding: densityTokens['--lobe-density-space-xs'],
    position: 'absolute',
    // The rail's center, so scaling reads as the panel unfolding from it. The
    // vertical centering is a motion `y`, which composes with the scale.
    transformOrigin: { 'default': 'right center', ':dir(rtl)': 'left center' },
    width: 240,
  },
  panelCompact: {
    borderRadius: 8,
    width: 220,
  },
  search: {
    marginBlockEnd: densityTokens['--lobe-density-space-xs'],
  },
  title: {
    color: cssVar.colorTextTertiary,
    display: 'flex',
    fontSize: 12,
    justifyContent: 'space-between',
    paddingBlockStart: densityTokens['--lobe-density-space2xs'],
    paddingBlockEnd: densityTokens['--lobe-density-space-xs'],
    paddingInline: 8,
  },
  titleCount: {
    fontVariantNumeric: 'tabular-nums',
  },
});

const LINE_WIDTH: Record<number, number> = { 1: 20, 2: 14, 3: 9 };
const ITEM_INDENT: Record<number, number> = { 1: 8, 2: 20, 3: 32 };

/** Width of the strip the rail (including its hover area) takes from the pane's inline end. */
export const TOC_RAIL_GUTTER = RAIL_INSET + RAIL_PADDING_INLINE * 2 + LINE_WIDTH[1];

const railFade = (start: number, end: number, count: number) => {
  const before = start > 0;
  const after = end < count;
  if (before && after) return RAIL_FADE;
  if (before) return RAIL_FADE_TOP;
  if (after) return RAIL_FADE_BOTTOM;
};

interface TableOfContentsProps {
  /** Editor holding the page body; the outline comes from its document, so blocks a virtualized body has not mounted still count. */
  editor?: IEditor;
  /** Called when the rail appears or disappears, so the pane can keep content out of its way. */
  onVisibleChange?: (visible: boolean) => void;
  /** Scrollable pane wrapping the body. */
  scrollRef: RefObject<HTMLElement | null>;
}

const Outline = memo<Required<Pick<TableOfContentsProps, 'editor'>> & TableOfContentsProps>(
  ({ editor, onVisibleChange, scrollRef }) => {
    const { t } = useTranslation('file');
    const { compact } = useDensity();
    const [expanded, setExpanded] = useState(false);
    const [query, setQuery] = useState('');
    const navRef = useRef<HTMLElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    // A clicked heading near the end of the page may never reach the top of the
    // pane, so it stays active until the user scrolls on their own.
    const [pinnedKey, setPinnedKey] = useState<string | null>(null);
    // Once the pane is scrolled to the bottom, a short final section may never
    // reach the threshold, so the last heading is active.
    const [atBottom, setAtBottom] = useState(false);

    const getScrollContainer = useCallback(() => scrollRef.current, [scrollRef]);
    const { activeKey, items, service } = useToc({
      editor,
      getScrollContainer,
      maxDepth: MAX_DEPTH,
      offsetTop: ACTIVE_THRESHOLD,
    });
    const headings = useMemo(() => flattenTocTree(items), [items]);

    const pinnedIndex = pinnedKey ? headings.findIndex(({ key }) => key === pinnedKey) : -1;
    const activeIndex =
      pinnedIndex !== -1
        ? pinnedIndex
        : atBottom
          ? headings.length - 1
          : Math.max(
              headings.findIndex(({ key }) => key === activeKey),
              0,
            );
    const activeHeading: TocItem | undefined = headings[activeIndex];

    useEffect(() => {
      const pane = scrollRef.current;
      if (!pane) return;

      const measure = () =>
        setAtBottom(
          pane.scrollHeight > pane.clientHeight &&
            pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 1,
        );
      const releasePin = () => setPinnedKey(null);

      measure();
      pane.addEventListener('scroll', measure, { passive: true });
      // Pointer input covers scrollbar clicks and thumb drags.
      pane.addEventListener('pointerdown', releasePin, { passive: true });
      pane.addEventListener('wheel', releasePin, { passive: true });
      pane.addEventListener('touchstart', releasePin, { passive: true });
      pane.addEventListener('keydown', releasePin);

      return () => {
        pane.removeEventListener('scroll', measure);
        pane.removeEventListener('pointerdown', releasePin);
        pane.removeEventListener('wheel', releasePin);
        pane.removeEventListener('touchstart', releasePin);
        pane.removeEventListener('keydown', releasePin);
      };
    }, [scrollRef]);

    const scrollToHeading = useCallback(
      (heading: TocItem) => {
        setPinnedKey(heading.key);
        service?.jumpTo(heading.key, {
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          container: scrollRef.current,
          offsetTop: SCROLL_MARGIN,
        });
      },
      [scrollRef, service],
    );

    const long = headings.length > FULL_RAIL_MAX;
    const shown = useMemo(() => filterHeadings(headings, query), [headings, query]);
    const rail = railRange(headings.length, activeIndex);
    const fade = rail.windowed ? railFade(rail.start, rail.end, headings.length) : undefined;

    // A long outline opens on the section being read, not on its first heading.
    useLayoutEffect(() => {
      if (!expanded) return;
      const panel = panelRef.current;
      const current = panel?.querySelector<HTMLElement>('[aria-current="location"]');
      if (!panel || !current) return;
      panel.scrollTop = current.offsetTop - (panel.clientHeight - current.offsetHeight) / 2;
    }, [expanded]);

    const visible = headings.length >= MIN_HEADINGS;

    useEffect(() => {
      onVisibleChange?.(visible);
    }, [onVisibleChange, visible]);

    useEffect(() => () => onVisibleChange?.(false), [onVisibleChange]);

    const collapse = () => {
      setExpanded(false);
      setQuery('');
    };

    if (!visible) return null;

    // Reduced motion keeps the fade but drops the scale.
    const collapsedScale = prefersReducedMotion() ? 1 : PANEL_COLLAPSED_SCALE;

    return (
      <nav
        aria-label={t('pageEditor.toc.title')}
        ref={navRef}
        {...stylex.props(styles.container)}
        onFocus={() => setExpanded(true)}
        onMouseEnter={() => setExpanded(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) collapse();
        }}
        onMouseLeave={() => {
          // Typing a search keeps the panel open after the pointer drifts off it.
          if (!navRef.current?.contains(document.activeElement)) collapse();
        }}
      >
        {/* Focusable so keyboard users can open the panel the way hover does. */}
        <div
          aria-label={t('pageEditor.toc.title')}
          role="button"
          tabIndex={0}
          {...stylex.props(styles.lines, fade !== undefined && styles.linesFade(fade))}
        >
          {headings.slice(rail.start, rail.end).map((heading, offset) => (
            <div
              data-toc-line=""
              key={heading.key}
              {...stylex.props(
                styles.line,
                styles.lineWidth(LINE_WIDTH[heading.depth] ?? LINE_WIDTH[3]),
                rail.start + offset === activeIndex && styles.lineActive,
              )}
            />
          ))}
        </div>
        {rail.windowed && (
          <div aria-hidden {...stylex.props(styles.counter)}>
            <span {...stylex.props(styles.counterActive)}>{activeIndex + 1}</span>
            <span>{headings.length}</span>
          </div>
        )}
        <AnimatePresence>
          {expanded && (
            <m.div
              animate={{ opacity: 1, pointerEvents: 'auto', scale: 1 }}
              // The spring settles well after the panel is invisible; until it
              // unmounts it must not catch hovers or clicks meant for the page.
              exit={{ opacity: 0, pointerEvents: 'none', scale: collapsedScale }}
              // `y` centers the panel on the rail; no target animates it.
              initial={{ opacity: 0, scale: collapsedScale, y: '-50%' }}
              ref={panelRef}
              transition={PANEL_SPRING}
              {...stylex.props(styles.panel, compact && styles.panelCompact)}
            >
              <div {...stylex.props(styles.title)}>
                <span>{t('pageEditor.toc.title')}</span>
                {long && (
                  <span {...stylex.props(styles.titleCount)}>
                    {activeIndex + 1} / {headings.length}
                  </span>
                )}
              </div>
              {long && (
                <div {...stylex.props(styles.search)}>
                  <Input
                    allowClear
                    aria-label={t('pageEditor.toc.search')}
                    placeholder={t('pageEditor.toc.search')}
                    prefix={<Icon icon={SearchIcon} />}
                    size={'small'}
                    value={query}
                    variant={'filled'}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && shown[0]) scrollToHeading(shown[0]);
                    }}
                  />
                </div>
              )}
              {shown.length === 0 && (
                <div {...stylex.props(styles.empty)}>{t('pageEditor.toc.noMatch')}</div>
              )}
              {shown.map((heading) => (
                <div
                  aria-current={heading === activeHeading ? 'location' : undefined}
                  key={heading.key}
                  role="link"
                  {...stylex.props(
                    styles.item,
                    styles.itemIndent(ITEM_INDENT[heading.depth] ?? ITEM_INDENT[3]),
                    heading === activeHeading && styles.itemActive,
                  )}
                  tabIndex={0}
                  title={heading.title}
                  onClick={() => scrollToHeading(heading)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') scrollToHeading(heading);
                  }}
                >
                  {heading.title}
                </div>
              ))}
            </m.div>
          )}
        </AnimatePresence>
      </nav>
    );
  },
);

Outline.displayName = 'PageTableOfContentsOutline';

const TableOfContents = ({ editor, ...props }: TableOfContentsProps) =>
  editor ? <Outline editor={editor} {...props} /> : null;

TableOfContents.displayName = 'PageTableOfContents';

export default TableOfContents;
