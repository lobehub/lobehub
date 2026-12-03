import type { ContextSelection, MessageContextSelection } from '@lobechat/types';
import { memo, useCallback, useMemo } from 'react';

import ReplyQuoteLine from '@/features/Conversation/components/ReplyQuoteLine';
import { highlightReplySource } from '@/features/Conversation/components/ReplyQuoteLine/highlight';

import { dataSelectors, useConversationStore } from '../../../store';
import { resolveReplyLine } from './replyLine';

const SentReply = memo<{ reply: MessageContextSelection }>(({ reply }) => {
  const sourceExists = useConversationStore(
    (s) => !!dataSelectors.getDisplayMessageById(reply.messageId)(s),
  );
  const scrollToMessage = useConversationStore((s) => s.scrollToMessage);

  const jumpToSource = useCallback(() => {
    scrollToMessage(reply.messageId, { align: 'center', smooth: true });
    highlightReplySource(reply.messageId, reply.content);
  }, [reply.content, reply.messageId, scrollToMessage]);

  return (
    <ReplyQuoteLine
      sender={reply.senderName}
      text={reply.content}
      onClick={sourceExists ? jumpToSource : undefined}
    />
  );
});

SentReply.displayName = 'UserMessageSentReply';

interface ReplyHeaderLineProps {
  content?: string;
  contextSelections?: ContextSelection[];
}

const ReplyHeaderLine = memo<ReplyHeaderLineProps>(({ content, contextSelections }) => {
  const line = useMemo(
    () => resolveReplyLine(content, contextSelections),
    [content, contextSelections],
  );

  if (!line) return null;
  if (line.kind === 'reply') return <SentReply reply={line.reply} />;

  return (
    <ReplyQuoteLine data-testid={'referenced-message'} sender={line.sender} text={line.text} />
  );
});

ReplyHeaderLine.displayName = 'UserMessageReplyHeaderLine';

export default ReplyHeaderLine;
