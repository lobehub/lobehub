import { Activity, type ComponentProps, memo } from 'react';

import { ChannelConversation } from './ChannelConversation';

/**
 * Memoized because its props are stable while hidden and when revealed: switching back to a
 * kept conversation then renders none of its messages again (profiled at 40-120ms for 40).
 */
const Conversation = memo(ChannelConversation);

interface KeptConversationProps extends ComponentProps<typeof ChannelConversation> {
  visible: boolean;
}

/**
 * A visited Channel's main conversation, mounted but hidden while another is open. Revealing it
 * shows the conversation as it was; while hidden it runs no effects, so it neither polls nor
 * listens for events nor sends read receipts. A hidden one still re-renders for any context it
 * reads that changes, so nothing inside should subscribe to the route (see `useFollowSent`).
 */
export const KeptConversation = ({ visible, ...props }: KeptConversationProps) => (
  <Activity mode={visible ? 'visible' : 'hidden'} name="ChannelConversation">
    <Conversation {...props} />
  </Activity>
);
