import { shinyTextStyles as sharedShinyTextStyles } from '@lobechat/shared-tool-ui/styles';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

const ellipsis = stylex.keyframes({
  to: { width: '1.25em' },
});

const styles = stylex.create({
  dotLoading: {
    '::after': {
      content: "'\\2026'", // ascii code for the ellipsis character

      overflow: 'hidden',
      display: 'inline-block',

      width: 0,

      verticalAlign: 'bottom',

      animationName: ellipsis,
      animationDuration: '900ms',
      animationTimingFunction: 'steps(4, end)',
      animationIterationCount: 'infinite',
    },
  },
  elapsedTime: {
    color: cssVar.colorTextTertiary,
  },
  errorText: {
    color: cssVar.colorError,
  },
});

export const dotLoading = styles.dotLoading;

export const elapsedTimeStyles = {
  elapsedTime: styles.elapsedTime,
};

/** `shinyText` needs lobe-ui's `textStyles.shiny` beside it; see the shared definition. */
export const shinyTextStyles = {
  errorText: styles.errorText,
  shinyText: sharedShinyTextStyles.shinyText,
};
