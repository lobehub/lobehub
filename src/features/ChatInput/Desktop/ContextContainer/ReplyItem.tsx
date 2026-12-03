import * as stylex from '@stylexjs/stylex';
import { memo, useCallback } from 'react';

import { useChatInputStore } from '@/features/ChatInput/store';
import ReplyQuoteLine from '@/features/Conversation/components/ReplyQuoteLine';
import { fileChatSelectors, useFileStore } from '@/store/file';

const styles = stylex.create({
  root: { paddingBlockStart: '8px', paddingInline: '4px' },
});

const ReplyItem = memo(() => {
  const contextSelectionKey = useChatInputStore((s) => s.contextSelectionKey);
  const reply = useFileStore((s) =>
    fileChatSelectors
      .chatContextSelections(contextSelectionKey)(s)
      .find((item) => item.source === 'message'),
  );
  const removeSelection = useFileStore((s) => s.removeChatContextSelection);

  const remove = useCallback(() => {
    if (contextSelectionKey && reply)
      removeSelection({ contextKey: contextSelectionKey, id: reply.id });
  }, [contextSelectionKey, removeSelection, reply]);

  if (!reply) return null;

  return (
    <div {...stylex.props(styles.root)}>
      <ReplyQuoteLine sender={reply.senderName ?? ''} text={reply.content} onRemove={remove} />
    </div>
  );
});

ReplyItem.displayName = 'ChatInputReplyItem';

export default ReplyItem;
