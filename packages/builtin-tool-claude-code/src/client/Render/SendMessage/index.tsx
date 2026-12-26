'use client';

import { ToolResult, ToolResultStatus, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { SendMessageArgs, SendMessageResult } from '../../../types';

const parseResult = (content: unknown): SendMessageResult | undefined => {
  if (content && typeof content === 'object') return content as SendMessageResult;
  if (typeof content !== 'string' || !content.trim()) return undefined;
  try {
    return JSON.parse(content) as SendMessageResult;
  } catch {
    return undefined;
  }
};

/**
 * Unfolded body of a message to a subagent. The inspector header above it
 * already reads "Message subagent: <summary>", so the card shows only what
 * the header cannot: the full message, and why it did not arrive if it failed.
 * Delivery itself is the tick in the header.
 */
const SendMessage = memo<BuiltinRenderProps<SendMessageArgs>>(({ args, content }) => {
  const { t } = useTranslation('plugin');

  const body = args?.message ?? args?.content;

  const result = parseResult(content);
  const failed = result?.success === false;

  if (!body && !failed) return null;

  return (
    <ToolResult>
      {body && <ToolResultText>{body}</ToolResultText>}
      {failed && (
        <ToolResultStatus title={t('toolResult.failed')} tone={'error'}>
          {result.message}
        </ToolResultStatus>
      )}
    </ToolResult>
  );
});

SendMessage.displayName = 'ClaudeCodeSendMessage';

export default SendMessage;
