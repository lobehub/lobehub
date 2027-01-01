import { Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode } from 'react';

import { sx } from '@/styles/sx';

import { revealStyles } from '../revealStyles';
import type { ChatItemProps } from '../type';

// Inline time and pending feedback share one line. Keep the row anchored
// even while the feedback fades out or has no content between steps.
const HAS_OVERLAY = ':has(> [data-action-overlay])';
const styles = stylex.create({
  overlayHost: {
    position: { default: null, [HAS_OVERLAY]: 'relative' },
    width: { default: null, [HAS_OVERLAY]: '100%' },
    minHeight: { default: null, [HAS_OVERLAY]: '20px' },
    justifyContent: { default: null, [HAS_OVERLAY]: 'flex-end' },
    columnGap: { default: null, [HAS_OVERLAY]: 0 },
    visibility: { 'default': null, ':has(> [data-action-overlay]:not(:empty))': 'hidden' },
  },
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
      {...sx(isUser && !!actionAddon && styles.overlayHost, {
        alignSelf: isUser ? 'flex-end' : 'flex-start',
      })}
    >
      {leading}
      {!isUser && actionAddon}
      {actions && (
        <Flexbox horizontal align={'center'} role="menubar" {...stylex.props(revealStyles.menubar)}>
          {actions}
        </Flexbox>
      )}
      {isUser && actionAddon}
    </Flexbox>
  );
});

export default Actions;
