import type { FlowStepContextSelection, MessageContextSelection } from '@lobechat/types';
import { cssVar, Flexbox, Icon, Text } from '@lobehub/ui';
import { ReplyIcon } from 'lucide-react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import ReplyQuoteLine from '@/features/Conversation/components/ReplyQuoteLine';
import { highlightReplySource } from '@/features/Conversation/components/ReplyQuoteLine/highlight';

import { dataSelectors, useConversationStore } from '../../../store';
import type { ReplyLine } from './replyLine';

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

const SentFlowStep = memo<{ step: FlowStepContextSelection }>(({ step }) => {
  const { t } = useTranslation('agentGroup');

  return (
    <Flexbox horizontal align={'center'} gap={4}>
      <Icon color={cssVar.colorTextTertiary} icon={ReplyIcon} size={ICON_SIZE.xs} />
      <Text fontSize={12} type={'secondary'}>
        {t('flow.step.named', { number: step.stepNumber, title: step.title })}
      </Text>
    </Flexbox>
  );
});

SentFlowStep.displayName = 'UserMessageSentFlowStep';

const ReplyHeaderLine = memo<{ line: ReplyLine }>(({ line }) => {
  if (line.kind === 'reply') return <SentReply reply={line.reply} />;

  if (line.kind === 'flowStep') return <SentFlowStep step={line.step} />;

  return (
    <ReplyQuoteLine data-testid={'referenced-message'} sender={line.sender} text={line.text} />
  );
});

ReplyHeaderLine.displayName = 'UserMessageReplyHeaderLine';

export default ReplyHeaderLine;
