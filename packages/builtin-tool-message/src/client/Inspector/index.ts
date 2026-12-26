import type { BuiltinInspector } from '@lobechat/types';

import { MessageApiName } from '../../types';
import createSendInspector from './SendMessage';

export const MessageInspectors: Record<string, BuiltinInspector | undefined> = {
  [MessageApiName.sendMessage]: createSendInspector(MessageApiName.sendMessage),
  [MessageApiName.sendDirectMessage]: createSendInspector(MessageApiName.sendDirectMessage),
  [MessageApiName.replyToThread]: createSendInspector(MessageApiName.replyToThread),
  [MessageApiName.readMessages]: undefined,
  [MessageApiName.readDocument]: undefined,
};
