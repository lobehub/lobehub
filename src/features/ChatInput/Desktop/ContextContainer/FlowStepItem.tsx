import type { ChatContextContent } from '@lobechat/types';
import { Icon, Tag } from '@lobehub/ui';
import { ReplyIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatInputStore } from '@/features/ChatInput/store';
import { useFileStore } from '@/store/file';

/** The flow step the next message is about. */
const FlowStepItem = memo<ChatContextContent>(({ id, stepNumber, title }) => {
  const { t } = useTranslation('agentGroup');
  const contextSelectionKey = useChatInputStore((s) => s.contextSelectionKey);
  const removeSelection = useFileStore((s) => s.removeChatContextSelection);

  return (
    <Tag
      closable
      data-testid={'flow-step-reference'}
      icon={<Icon icon={ReplyIcon} />}
      size={'large'}
      onClose={() => {
        if (contextSelectionKey) removeSelection({ contextKey: contextSelectionKey, id });
      }}
    >
      {t('flow.step.named', { number: stepNumber, title })}
    </Tag>
  );
});

FlowStepItem.displayName = 'FlowStepItem';

export default FlowStepItem;
