'use client';

import * as stylex from '@stylexjs/stylex';
import { type FC } from 'react';
import { Outlet } from 'react-router';

import MobileContentLayout from '@/components/server/MobileNavLayout';
import { AgentNotFoundGuard } from '@/features/AgentNotFound';
import ChannelRunTopicView from '@/features/ChannelRunTopics/TopicView';
import { useIsChannelRunTopicRoute } from '@/features/ChannelRunTopics/useIsChannelRunTopicRoute';
import ChatHydration from '@/routes/(main)/agent/features/Conversation/ChatHydration';
import ChatHeader from '@/routes/(mobile)/chat/features/ChatHeader';

import { styles } from './style';

// Agent init and id sync live one level up in the agent scope layout
// (`(mobile)/agent/_layout`), which the chat shares with the sub-pages.
const Layout: FC = () => {
  // A Channel run shares the Agent's topic URL but reads as the Channel's transcript, with its
  // own header and no composer.
  const channelRun = useIsChannelRunTopicRoute();

  if (channelRun)
    return (
      <>
        <ChatHydration />
        <ChannelRunTopicView />
      </>
    );

  return (
    <MobileContentLayout
      className={stylex.props(styles.mainContainer).className}
      header={<ChatHeader />}
    >
      {/* Same 404 fallback as the desktop agent layout: only the content area
          collapses when the routed agent is gone or turned private. */}
      <AgentNotFoundGuard showAgentList>
        <Outlet />
      </AgentNotFoundGuard>
    </MobileContentLayout>
  );
};

export default Layout;
