'use client';

import { Outlet } from 'react-router';

import { RenderProfiler } from '@/components/RenderProfiler';
import ChannelRunTopicView from '@/features/ChannelRunTopics/TopicView';
import { useIsChannelRunTopicRoute } from '@/features/ChannelRunTopics/useIsChannelRunTopicRoute';
import ConversationWorkspace from '@/features/Conversation/Workspace';
import ChatHydration from '@/routes/(main)/agent/features/Conversation/ChatHydration';
import ChatHeader from '@/routes/(main)/agent/features/Conversation/Header';

const ChatLayout = () => {
  // A Channel run opens at the Agent's topic URL, beside the same sidebar, but reads as the
  // Channel's transcript: no composer, working panel or terminal writing into its context.
  // Hydration still runs so the sidebar marks its row and a click on another topic navigates.
  const channelRun = useIsChannelRunTopicRoute();

  return (
    <RenderProfiler region={'conversation'}>
      {channelRun ? (
        <>
          <ChatHydration />
          <ChannelRunTopicView />
        </>
      ) : (
        <ConversationWorkspace floatingHeader header={<ChatHeader />}>
          <Outlet />
        </ConversationWorkspace>
      )}
    </RenderProfiler>
  );
};

export default ChatLayout;
