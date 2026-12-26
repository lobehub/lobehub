import type { BuiltinRender } from '@lobechat/types';

import { MessageApiName } from '../../types';
import SendMessageRender from './SendMessage';

export const MessageRenders: Record<string, BuiltinRender | undefined> = {
  // The three send APIs share one card: same body, same attachment outcome,
  // only the destination field differs.
  [MessageApiName.sendMessage]: SendMessageRender as BuiltinRender,
  [MessageApiName.sendDirectMessage]: SendMessageRender as BuiltinRender,
  [MessageApiName.replyToThread]: SendMessageRender as BuiltinRender,
  [MessageApiName.readMessages]: undefined,
  [MessageApiName.readDocument]: undefined,
  [MessageApiName.searchMessages]: undefined,
};
