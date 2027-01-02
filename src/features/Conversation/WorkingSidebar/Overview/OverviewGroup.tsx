import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode } from 'react';

import { sidebarRow } from '@/styles/density.stylex';
import { motionTokens } from '@/styles/motion.stylex';

import { SectionHeader } from './SectionHeader';

const styles = stylex.create({
  // Collapsed until something inside renders, so what loads late (device status, ports, a
  // running task) eases in instead of popping, and what empties eases out (LOBE-UX-040).
  // Content already there on the first paint starts open: a transition needs a change.
  reveal: {
    display: 'grid',
    // A single track that may shrink below its content, so long rows ellipsize instead of
    // widening the card.
    gridTemplateColumns: 'minmax(0, 1fr)',
    gridTemplateRows: { 'default': '0fr', ':has([data-overview-reveal]:not(:empty))': '1fr' },
    opacity: { 'default': 0, ':has([data-overview-reveal]:not(:empty))': 1 },
    transitionProperty: 'grid-template-rows, opacity',
    transitionDuration: {
      'default': `${motionTokens.springNoBounceDuration}, 220ms`,
      '@media (prefers-reduced-motion: reduce)': '0s',
    },
    transitionTimingFunction: `${motionTokens.springNoBounce}, ease`,
  },
  // Clips the collapsed height only; row actions and focus rings may still reach sideways.
  clip: { minWidth: 0, minHeight: 0, overflowX: 'visible', overflowY: 'clip' },
  content: { display: 'flex', flexDirection: 'column', gap: '1px' },
  // Each slot carries the space above it, so a hidden slot leaves no gap behind.
  rowSpaced: { paddingBlockStart: '1px' },
  sectionSpaced: { paddingBlockStart: sidebarRow.sectionGap },
  group: { display: 'flex', flexDirection: 'column', paddingBlockStart: sidebarRow.sectionGap },
  // Cancels the space above whichever slot comes first in a group without a header.
  headless: { marginBlockStart: `calc(-1 * ${sidebarRow.sectionGap})` },
});

interface RevealProps {
  children?: ReactNode;
  /** Space above the slot: `section` between self-titled sections, `row` between rows. */
  spacing?: 'row' | 'section';
}

/** One late-arriving part of the Overview: shown, with a transition, once it renders anything. */
export const Reveal = memo<RevealProps>(({ children, spacing = 'row' }) => (
  <div {...stylex.props(styles.reveal)}>
    <div {...stylex.props(styles.clip)}>
      <div
        data-overview-reveal
        {...stylex.props(
          styles.content,
          spacing === 'section' ? styles.sectionSpaced : styles.rowSpaced,
        )}
      >
        {children}
      </div>
    </div>
  </div>
));

Reveal.displayName = 'OverviewReveal';

interface OverviewGroupProps {
  actions?: ReactNode;
  /** Reveal slots; the group, header included, shows only while one of them has content. */
  children: ReactNode;
  testId?: string;
  title?: ReactNode;
}

/**
 * One question the Overview answers (what is running, what came out, where it runs, where to
 * go). It owns its header and the space around it, so sections only render their rows.
 */
export const OverviewGroup = memo<OverviewGroupProps>(({ actions, children, testId, title }) => (
  <section data-testid={testId} {...stylex.props(styles.reveal)}>
    <div {...stylex.props(styles.clip)}>
      <div {...stylex.props(styles.group)}>
        {title && <SectionHeader actionsVisible actions={actions} title={title} />}
        <div {...stylex.props(!title && styles.headless)}>{children}</div>
      </div>
    </div>
  </section>
));

OverviewGroup.displayName = 'OverviewGroup';

/** Stacks groups; cancels the space above whichever group shows first. */
export const OverviewGroups = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.headless)}>{children}</div>
);
