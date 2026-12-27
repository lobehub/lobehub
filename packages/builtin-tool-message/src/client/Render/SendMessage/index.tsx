'use client';

import { ToolResult, ToolResultEmpty, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Flexbox } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  SendAttachmentsOutcome,
  SendMessageAttachment,
  SendMessageEmbed,
} from '../../../types';
import { AttachmentFiles, AttachmentImages } from './Attachments';
import { pairAttachmentFailures } from './utils';

/**
 * The params the three send APIs share. Each names its destination
 * differently — `channelId` (sendMessage), `userId` (sendDirectMessage),
 * `threadId` (replyToThread).
 */
interface SendArgs {
  attachments?: SendMessageAttachment[];
  channelId?: string;
  content?: string;
  embeds?: SendMessageEmbed[];
  replyTo?: string;
  threadId?: string;
  userId?: string;
}

interface SendState extends SendAttachmentsOutcome {
  channelId?: string;
  messageId?: string;
  threadId?: string;
}

/**
 * What went out: the text, then its attachments. The title row names the
 * platform and carries the tick, so there is no line for "sent".
 */
const SendMessage = memo<BuiltinRenderProps<SendArgs, SendState, string>>(
  ({ args, pluginState }) => {
    const { t } = useTranslation('plugin');

    const text = args?.content?.trim();
    const rows = pairAttachmentFailures(args?.attachments, pluginState?.attachmentFailures);
    const embedCount = args?.embeds?.length ?? 0;
    if (!text && rows.length === 0 && embedCount === 0) return null;

    return (
      <Flexbox gap={8}>
        <ToolResult>
          {text && (
            <ToolResultText label={args?.replyTo && t('builtins.lobe-message.send.reply')}>
              {text}
            </ToolResultText>
          )}
          <AttachmentFiles rows={rows} />
          {embedCount > 0 && (
            <ToolResultEmpty>
              {t('builtins.lobe-message.send.embeds', { count: embedCount })}
            </ToolResultEmpty>
          )}
        </ToolResult>
        <AttachmentImages rows={rows} />
      </Flexbox>
    );
  },
);

SendMessage.displayName = 'MessageSendMessageRender';

export default SendMessage;
