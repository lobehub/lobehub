import { Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode } from 'react';

import { revealStyles } from '../revealStyles';
import type { ChatItemProps } from '../type';

const styles = stylex.create({
  // Lets the action row shrink so it stays inside the message at narrow widths.
  menubar: { minWidth: 0 },
});

export interface ActionsProps {
  actionAddon?: ChatItemProps['actionAddon'];
  actions: ChatItemProps['actions'];
  leading?: ReactNode;
  placement?: ChatItemProps['placement'];
}

const Actions = memo<ActionsProps>(({ actionAddon, leading, placement, actions }) => {
  const isUser = placement === 'right';
  return (
    <Flexbox
      align={'center'}
      direction={'horizontal'}
      gap={4}
      style={{
        alignSelf: isUser ? 'flex-end' : 'flex-start',
        maxWidth: '100%',
      }}
    >
      {leading}
      {!isUser && actionAddon}
      {actions && (
        <Flexbox
          horizontal
          align={'center'}
          role="menubar"
          {...stylex.props(revealStyles.menubar, styles.menubar)}
        >
          {actions}
        </Flexbox>
      )}
      {isUser && actionAddon}
    </Flexbox>
  );
});

export default Actions;
