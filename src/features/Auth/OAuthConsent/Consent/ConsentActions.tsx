'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode } from 'react';

const styles = stylex.create({
  bar: {
    'position': 'sticky',
    'zIndex': 1,
    'insetBlockEnd': 0,
    'paddingBlock': '8px',
    'backgroundColor': cssVar.colorBgContainer,
    // The scroll area keeps 16px of padding under the bar; cover it so rows do not show there.
    'boxShadow': `0 16px 0 0 ${cssVar.colorBgContainer}`,
    // Content scrolling under the bar fades out instead of being cut at a hard edge.
    '::before': {
      content: '""',
      position: 'absolute',
      insetInline: 0,
      insetBlockEnd: '100%',
      height: '24px',
      pointerEvents: 'none',
      backgroundImage: `linear-gradient(to bottom, transparent, ${cssVar.colorBgContainer})`,
    },
  },
});

interface ConsentActionsProps {
  children: ReactNode;
}

/**
 * The page's decision buttons. They stick to the bottom of the auth frame's scroll area, so on a
 * long permission list (or a short phone screen) "Authorize" stays in view while the list
 * scrolls; on a short page they sit in place under the content.
 */
const ConsentActions = memo<ConsentActionsProps>(({ children }) => (
  <div {...stylex.props(styles.bar)}>{children}</div>
));

ConsentActions.displayName = 'ConsentActions';

export default ConsentActions;
