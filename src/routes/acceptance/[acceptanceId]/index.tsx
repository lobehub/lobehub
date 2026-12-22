'use client';

import AcceptanceViewer from '@/features/Acceptance/Viewer';
import { OriginConversationProvider } from '@/features/Acceptance/Viewer/Conversation/originConversation';
import TopicPanel from '@/features/Acceptance/Viewer/Conversation/TopicPanel';

export default function AcceptanceRoute() {
  return (
    <OriginConversationProvider TopicPanel={TopicPanel}>
      <AcceptanceViewer />
    </OriginConversationProvider>
  );
}
