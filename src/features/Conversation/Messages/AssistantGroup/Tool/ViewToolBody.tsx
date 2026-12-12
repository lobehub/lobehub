// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the A2UI floor and card are the library's own DOM without slots
import { createStaticStyles } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode } from 'react';

import { sx } from '@/styles/sx';

import { viewToolMarker } from './markers.stylex';

const styles = stylex.create({
  actions: {
    position: 'absolute',
    zIndex: 1,
    insetBlockStart: '6px',
    insetInlineEnd: '6px',
    opacity: {
      'default': 0,
      '@media (hover: none)': 1,
      [stylex.when.ancestor(':hover', viewToolMarker)]: 1,
      [stylex.when.ancestor(':focus-within', viewToolMarker)]: 1,
    },
    transition: 'opacity 0.15s',
  },
  root: {
    position: 'relative',
    marginBlockStart: '4px',
    marginBlockEnd: '8px',
  },
});

const fallback = createStaticStyles(({ css }) => ({
  root: css`
    & [data-a2ui='floor'] {
      padding: 0;
      border: none;
      background: none;
    }

    & [data-a2ui='floor'] > a2ui-react-card > div > div {
      padding-inline: 0;
      border: none;
      border-radius: 0;
      background: none;
      box-shadow: none;
    }
  `,
}));

interface ViewToolBodyProps {
  actions?: ReactNode;
  children: ReactNode;
}

const ViewToolBody = memo<ViewToolBodyProps>(({ actions, children }) => (
  <div className={sx(styles.root, viewToolMarker, fallback.root).className}>
    {actions && <div {...stylex.props(styles.actions)}>{actions}</div>}
    {children}
  </div>
));

ViewToolBody.displayName = 'GroupViewToolBody';

export default ViewToolBody;
