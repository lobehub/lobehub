'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { mimeTypeMap } from '@/components/FileIcon/config';
import { sx } from '@/styles/sx';

/** Three pages take turns, each on screen for this long. */
export const PAGE_MS = 2400;
const PAGE_COUNT = 3;
const CYCLE_MS = PAGE_MS * PAGE_COUNT;
/** The parts of a page arrive one after another. */
const STEP_MS = 60;

const REDUCED = '@media (prefers-reduced-motion: reduce)';
const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';

// Percentages are of the whole cycle, of which a page has the first third.
const pageOn = stylex.keyframes({
  '0%': { opacity: 0 },
  '0.1%': { opacity: 1 },
  '30%': { animationTimingFunction: 'ease-in', opacity: 1 },
  '33.2%': { opacity: 0 },
  '100%': { opacity: 0 },
});
const arrive = stylex.keyframes({
  '0%': { animationTimingFunction: EASE_OUT, opacity: 0, transform: 'translateY(8px)' },
  '4.2%': { opacity: 1, transform: 'none' },
  '60%': { opacity: 1, transform: 'none' },
  '60.1%': { opacity: 0, transform: 'translateY(8px)' },
  '100%': { opacity: 0, transform: 'translateY(8px)' },
});
const grow = stylex.keyframes({
  '0%': { animationTimingFunction: EASE_OUT, transform: 'scaleY(0)' },
  '5.5%': { transform: 'scaleY(1)' },
  '60%': { transform: 'scaleY(1)' },
  '60.1%': { transform: 'scaleY(0)' },
  '100%': { transform: 'scaleY(0)' },
});

const styles = stylex.create({
  accent: (color: string) => ({ backgroundColor: color }),
  arrive: { animationName: { default: arrive, [REDUCED]: 'none' } },
  bar: {
    backgroundColor: cssVar.colorFillSecondary,
    borderTopLeftRadius: '3px',
    borderTopRightRadius: '3px',
    flex: '1',
    transformOrigin: 'bottom',
  },
  block: { backgroundColor: cssVar.colorFillSecondary, borderRadius: '4px', flex: 'none' },
  cycle: {
    animationDuration: `${CYCLE_MS}ms`,
    animationFillMode: 'backwards',
    animationIterationCount: 'infinite',
    animationTimingFunction: 'linear',
  },
  grow: { animationName: { default: grow, [REDUCED]: 'none' } },
  page: {
    animationName: { default: pageOn, [REDUCED]: 'none' },
    inset: 0,
    paddingBlock: '7%',
    paddingInline: '8%',
    position: 'absolute',
  },
  /** Without motion the chart page stands still and the other two stay away. */
  restHidden: { display: { default: 'flex', [REDUCED]: 'none' } },
  root: {
    aspectRatio: '16 / 9',
    backgroundColor: cssVar.colorBgElevated,
    borderRadius: '4px',
    boxShadow: `0 0 0 1px ${cssVar.colorBorderSecondary}`,
    flex: 'none',
    overflow: 'hidden',
    position: 'relative',
    width: '100%',
  },
});

const BARS = [34, 48, 42, 63, 88];

/** The colour of the .pptx badge on the file card. */
const accent = mimeTypeMap.pptx;

/**
 * A slide that lays itself out, page after page: the same drawing LobeHub's slides editor shows
 * while it opens (`DeckLoading/Page` in LobeHub Cloud). `shift` is how far the loop already is.
 */
const SlidePages = ({ shift }: { shift: number }) => {
  const at = (page: number, step = 0) => ({
    animationDelay: `${page * PAGE_MS + step * STEP_MS - shift}ms`,
  });
  const part = (
    page: number,
    step: number,
    box: { height: string; marginBlockEnd?: string; marginBlockStart?: string; width: string },
    accented = false,
  ) => (
    <div
      {...sx(
        styles.block,
        styles.cycle,
        styles.arrive,
        accented && styles.accent(accent),
        box,
        at(page, step),
      )}
    />
  );

  return (
    <div {...stylex.props(styles.root)}>
      <Flexbox {...sx(styles.page, styles.cycle, styles.restHidden, at(0))} justify={'center'}>
        {part(0, 0, { height: '2%', marginBlockEnd: '4%', width: '9%' }, true)}
        {part(0, 1, { height: '13%', width: '68%' })}
        {part(0, 2, { height: '13%', marginBlockStart: '2.5%', width: '44%' })}
        {part(0, 4, { height: '5%', marginBlockStart: '6%', width: '30%' })}
      </Flexbox>
      <Flexbox {...sx(styles.page, styles.cycle, at(1))}>
        {part(1, 0, { height: '9%', width: '42%' })}
        {part(1, 1, { height: '4.5%', marginBlockStart: '2.5%', width: '26%' })}
        <Flexbox
          horizontal
          align={'flex-end'}
          flex={1}
          style={{ gap: '9%', marginBlockStart: '6%', minHeight: 0 }}
        >
          {BARS.map((height, index) => (
            <div
              key={height}
              {...sx(
                styles.bar,
                styles.cycle,
                styles.grow,
                index === BARS.length - 1 && styles.accent(accent),
                { height: `${height}%` },
                at(1, 3 + index),
              )}
            />
          ))}
        </Flexbox>
      </Flexbox>
      <Flexbox {...sx(styles.page, styles.cycle, styles.restHidden, at(2))}>
        {part(2, 0, { height: '9%', width: '36%' })}
        <Flexbox horizontal flex={1} style={{ gap: '6%', marginBlockStart: '6%', minHeight: 0 }}>
          {part(2, 2, { height: '100%', width: '45%' })}
          <Flexbox flex={1} justify={'center'} style={{ gap: '8%' }}>
            {part(2, 3, { height: '7%', width: '22%' }, true)}
            {part(2, 4, { height: '6%', width: '94%' })}
            {part(2, 5, { height: '6%', width: '100%' })}
            {part(2, 6, { height: '6%', width: '88%' })}
            {part(2, 7, { height: '6%', width: '62%' })}
          </Flexbox>
        </Flexbox>
      </Flexbox>
    </div>
  );
};

export default SlidePages;
