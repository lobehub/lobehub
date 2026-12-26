import type { ChatToolPayloadWithResult } from '@lobechat/types';
import { Button } from '@lobehub/ui';
import { EyeIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import { useDensity } from '@/styles/density';

import { STEP_ACTION_ICON_SIZE } from '../../../components/stepTriggerStyles';
import { resolveLiveView } from '../liveView';

interface LiveViewButtonProps {
  /** The assistant message the call belongs to. */
  messageId: string;
  tool: ChatToolPayloadWithResult;
}

/** Opens the work of a running call beside the conversation. */
const LiveViewButton = memo<LiveViewButtonProps>(({ messageId, tool }) => {
  const { t } = useTranslation('chat');
  const { compact } = useDensity();

  const open = () => {
    const view = resolveLiveView(tool);
    if (!view) return;
    const { openFilePreview, openToolCall } = useChatStore.getState();
    if (view.type === 'file') openFilePreview({ fileId: view.fileId });
    else openToolCall({ identifier: tool.identifier, messageId, toolCallId: tool.id });
  };

  return (
    <Button
      icon={EyeIcon}
      size={'small'}
      style={compact ? { height: STEP_ACTION_ICON_SIZE.compact.blockSize } : undefined}
      type={'text'}
      onClick={(event) => {
        event.stopPropagation();
        open();
      }}
    >
      {t('workflow.liveView')}
    </Button>
  );
});

LiveViewButton.displayName = 'LiveViewButton';

export default LiveViewButton;
