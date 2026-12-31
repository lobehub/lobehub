import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { media } from '@lobehub/ui/stylex/media.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

/**
 * Page chrome shared by the dashboard pages (board list, one board, a
 * project's dashboards): a wide canvas — a board is read at a glance, so it
 * gets the width the chat column does not need — and one heading scale.
 */
export const dashboardPageStyles = stylex.create({
  canvas: {
    display: 'flex',
    flexDirection: 'column',
    gap: { default: '24px', [media.sm]: densityTokens['--lobe-density-section-gap'] },
    width: '100%',
    maxWidth: '1440px',
    marginInline: 'auto',
    paddingBlockStart: {
      default: '24px',
      [media.sm]: densityTokens['--lobe-density-card-padding'],
    },
    paddingBlockEnd: { default: '48px', [media.sm]: '32px' },
    paddingInline: { default: '32px', [media.sm]: densityTokens['--lobe-density-card-padding'] },
  },
  description: {
    maxWidth: '72ch',
    color: cssVar.colorTextSecondary,
  },
  heading: {
    flexDirection: { default: null, [media.sm]: 'column' },
    alignItems: { default: null, [media.sm]: 'stretch' },
  },
  scroll: {
    overflowY: 'auto',
    flex: '1',
    minHeight: 0,
  },
  sectionTitle: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 600,
    lineHeight: 1.4,
    color: cssVar.colorText,
  },
  title: {
    margin: 0,
    fontSize: '22px',
    fontWeight: 600,
    lineHeight: 1.3,
    color: cssVar.colorText,
    letterSpacing: '-0.01em',
  },
});
