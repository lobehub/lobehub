import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { generationItemMarker } from './markers.stylex';

const shimmer = stylex.keyframes({
  '0%': { opacity: 1 },
  '50%': { opacity: 0 },
  '100%': { opacity: 1 },
});

/**
 * `imageContainer` / `placeholderContainer` hosts carry `generationItemMarker`, so
 * hovering one reveals the `generationActionButton` inside it.
 */
export const styles = stylex.create({
  // Common styles for image action buttons
  generationActionButton: {
    position: 'absolute',
    zIndex: 10,
    insetBlockStart: '8px',
    insetInlineEnd: '8px',
    opacity: { default: 0, [stylex.when.ancestor(':hover', generationItemMarker)]: 1 },
    transition: `opacity 0.1s ${cssVar.motionEaseInOut}`,
  },

  layerBadge: {
    cursor: 'pointer',
    position: 'absolute',
    zIndex: 10,
    insetBlockEnd: '8px',
    insetInlineStart: '8px',
  },

  imageContainer: { position: 'relative', overflow: 'hidden', width: '100%' },

  placeholderContainer: { position: 'relative', overflow: 'hidden', width: '100%' },

  placeholderContainerLoading: {
    '::before': {
      content: "''",
      position: 'absolute',
      zIndex: 1,
      inset: 0,
      backgroundColor: cssVar.colorFillSecondary,
      backgroundImage: 'none',
      animationName: shimmer,
      animationDuration: '2s',
      animationTimingFunction: 'linear',
      animationIterationCount: 'infinite',
    },
  },
});
