import { type UIChatMessage } from '@lobechat/types';

import { excludeLoadingPlaceholders } from '@/features/ShareModal/excludeLoadingPlaceholders';

import { type BaseExportOptions } from './type';

interface JSONParams extends BaseExportOptions {
  messages: UIChatMessage[];
  systemRole: string;
}
export const generateMessages = ({
  messages,
  withSystemRole,
  includeTool,
  systemRole,
}: JSONParams) => {
  const defaultMessages = excludeLoadingPlaceholders(messages)
    .filter((m) => (!includeTool ? m.role !== 'tool' : true))
    .map((m) => ({
      content: m.content.trim(),
      role: m.role,
      tool_call_id: includeTool && m.tool_call_id ? m.tool_call_id : undefined,
      tools: includeTool && m.tools ? m.tools : undefined,
    }));

  return withSystemRole && !!systemRole
    ? [
        {
          content: systemRole,
          role: 'system',
        },
        ...defaultMessages,
      ]
    : defaultMessages;
};
