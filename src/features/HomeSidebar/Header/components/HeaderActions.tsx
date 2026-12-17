'use client';

import { ActionIcon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { InboxIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useHeaderActionSize } from '@/styles/density';

import { openInboxModal } from './InboxModal';
import { useInboxUnreadCount } from './useInboxUnreadCount';

const styles = stylex.create({
  wrapper: {
    position: 'relative',
    display: 'inline-flex',
  },
  count: {
    pointerEvents: 'none',
    position: 'absolute',
    insetBlockStart: '-2px',
    insetInlineEnd: '-4px',
    minWidth: '16px',
    height: '16px',
    paddingInline: '4px',
    borderRadius: '8px',
    fontSize: '10px',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: '16px',
    color: cssVar.colorTextLightSolid,
    textAlign: 'center',
    backgroundColor: cssVar.colorError,
  },
});

const formatCount = (count: number) => (count > 99 ? '99+' : String(count));

// Home is not a chat surface, so its header carries no "New chat" action: with
// only the workspace identity beside it, the button would not say what it
// creates. Starting a conversation lives where the context is — the Home
// composer, and the agent sidebar's "Start New Topic" once an agent is open.
// The top-right slot holds the notification inbox instead; Search is a row
// below Home.
const HeaderActions = () => {
  const { t } = useTranslation('notification');
  const headerActionSize = useHeaderActionSize(true);
  const { enabled, unreadCount } = useInboxUnreadCount();

  if (!enabled) return null;

  const title = t('inbox.title');

  return (
    <span {...stylex.props(styles.wrapper)}>
      <ActionIcon
        aria-label={unreadCount > 0 ? `${title} (${unreadCount})` : title}
        icon={InboxIcon}
        size={headerActionSize}
        title={title}
        onClick={() => openInboxModal()}
      />
      {unreadCount > 0 && <span {...stylex.props(styles.count)}>{formatCount(unreadCount)}</span>}
    </span>
  );
};

export default HeaderActions;
