import { MessageItem } from '@/features/Conversation';

/** The `ChatList` item of a conversation the viewer only reads, such as a guest's Channel run. */
export const renderReadOnlyMessage = (index: number, id: string) => (
  <MessageItem disableEditing id={id} index={index} key={id} />
);
