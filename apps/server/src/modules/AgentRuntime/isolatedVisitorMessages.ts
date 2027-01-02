import { ChannelApiName, ChannelIdentifier } from '@lobechat/const';
import type { ChatToolPayload, UIChatMessage } from '@lobechat/types';

/** Project raw rows before resolving attachments or folding tool results into assistant groups. */
export const projectIsolatedVisitorMessages = (
  messages: UIChatMessage[],
  operationId?: string,
): UIChatMessage[] => {
  // Only the assistant carries operation provenance. Tool call ids can repeat across turns.
  const posts = new Map<string, ChatToolPayload[]>();
  if (operationId) {
    for (const message of messages) {
      if (message.role !== 'assistant' || message.metadata?.operationId !== operationId) continue;
      const tools = message.tools?.filter(
        (tool) =>
          tool.identifier === ChannelIdentifier && tool.apiName === ChannelApiName.postMessage,
      );
      if (tools?.length) posts.set(message.id, tools);
    }
  }

  const projected: UIChatMessage[] = [];
  for (const { content, createdAt, id, parentId, role, tool_call_id, updatedAt } of messages) {
    const row = { content, createdAt, id, parentId, role, updatedAt };
    if (role === 'tool' && parentId) {
      const post = posts.get(parentId)?.find((tool) => tool.id === tool_call_id);
      if (post) projected.push({ ...row, plugin: post, tool_call_id });
    } else if (role === 'user' || role === 'assistant') {
      const tools = posts.get(id);
      if (tools || (typeof content === 'string' && content)) {
        projected.push({ ...row, ...(tools && { tools }) });
      }
    }
  }
  return projected;
};
