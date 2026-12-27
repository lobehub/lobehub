import type { ContextSelection, MessageContextSelection } from '@lobechat/types';

import { cleanSpeakerTag } from '@/store/chat/utils/cleanSpeakerTag';
import { splitReferencedMessage } from '@/store/chat/utils/parseReferencedMessage';

export type ReplyLine =
  | { kind: 'reply'; reply: MessageContextSelection }
  | { kind: 'reference'; sender: string; text: string };

export const resolveReplyLine = (
  content: string | undefined,
  contextSelections: ContextSelection[] | undefined,
): ReplyLine | undefined => {
  const reply = contextSelections?.find(
    (selection): selection is MessageContextSelection => selection.source === 'message',
  );
  if (reply) return { kind: 'reply', reply };
  if (!content) return;

  const { reference } = splitReferencedMessage(cleanSpeakerTag(content));
  if (!reference) return;

  return {
    kind: 'reference',
    sender: reference.sender,
    text: reference.selectedQuote || reference.text || '',
  };
};
