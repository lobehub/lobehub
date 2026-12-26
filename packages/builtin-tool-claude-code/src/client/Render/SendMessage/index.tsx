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
 * the header cannot: the full message and whether it was delivered.
 */
const SendMessage = memo<BuiltinRenderProps<SendMessageArgs>>(({ args, content }) => {
  const { t } = useTranslation('plugin');

  const body = args?.message ?? args?.content;

  const result = parseResult(content);
  // The tool's own confirmation embeds the opaque recipient id ("… to <id> at
  // its next tool round"), meaningless to a user — show a localized generic
  // status instead of echoing that raw string.
  const delivered = result?.success === true;

  if (!body && !delivered) return null;

  return (
    <ToolResult>
      {body && <ToolResultText>{body}</ToolResultText>}
      {delivered && (
        <ToolResultStatus
          title={t('builtins.lobe-claude-code.sendMessage.sent')}
          tone={'success'}
        />
      )}
    </ToolResult>
  );
});

SendMessage.displayName = 'ClaudeCodeSendMessage';

export default SendMessage;
