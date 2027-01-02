import type { ChatTopicBotContext } from '@lobechat/types';

/**
 * Whether a built-in agent's run may list Channels and post there as its Agent (`lh channel
 * list|post`). Every run may, whatever started it, except one answering someone in a bot
 * conversation who is not the bot's owner. Share visitors' runs get no `lh` sign-in at all.
 */
export const mayPostToChannels = (botContext?: Pick<ChatTopicBotContext, 'isOwner'>) =>
  !botContext || botContext.isOwner;
