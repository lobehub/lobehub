'use client';

import { ActionIcon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { InboxIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useNavLayout } from '@/hooks/useNavLayout';
import { useHeaderActionSize } from '@/styles/density';

import { resolveHeaderItems } from '../headerItems';
import { openInboxModal } from './InboxModal';
import { useInboxUnreadCount } from './useInboxUnreadCount';

const styles = stylex.create({
  wrapper: {
    position: 'relative',
    display: 'inline-flex',
  },
  dot: {
    pointerEvents: 'none',
    position: 'absolute',
    insetBlockStart: '4px',
    insetInlineEnd: '4px',
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    // Ring in the panel colour so the dot stays separated from the icon stroke.
    boxShadow: `0 0 0 1.5px ${cssVar.colorBgLayout}`,
    backgroundColor: cssVar.colorError,
  },
});

// Home is not a chat surface, so its header carries no "New chat" action: with
// only the workspace identity beside it, the button would not say what it
// creates. Starting a conversation lives where the context is — the Home
// composer, and the agent sidebar's "Start New Topic" once an agent is open.
// The top-right slot holds the notification inbox and, to its right, Search.
// Unread notifications show as a dot, not a count.
const HeaderActions = () => {
  const { t } = useTranslation('notification');
  const headerActionSize = useHeaderActionSize(true);
  const { enabled, unreadCount } = useInboxUnreadCount();
  const { topNavItems } = useNavLayout();
  const { search } = resolveHeaderItems(topNavItems);

  const title = t('inbox.title');
  const hasUnread = unreadCount > 0;

  return (
    <>
      {enabled && (
        <span {...stylex.props(styles.wrapper)}>
          <ActionIcon
            aria-label={hasUnread ? `${title} (${unreadCount})` : title}
            icon={InboxIcon}
            size={headerActionSize}
            title={title}
            onClick={() => openInboxModal()}
          />
          {hasUnread && <span data-testid="inbox-unread-dot" {...stylex.props(styles.dot)} />}
        </span>
      )}
      {search && (
        <ActionIcon
          aria-label={search.title}
          icon={search.icon}
          size={headerActionSize}
          title={search.title}
          onClick={search.onClick}
        />
      )}
    </>
  );
};

export default HeaderActions;
