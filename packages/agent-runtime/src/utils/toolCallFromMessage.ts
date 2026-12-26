import type { ChatPluginPayload, ChatToolPayload } from '@lobechat/types';

/**
 * Rebuild the call a tool message answers, as the executors expect it.
 *
 * A stored tool message keeps the call id in `tool_call_id`, beside `plugin`
 * rather than inside it, so `plugin` alone is not a `ChatToolPayload`. The
 * intervention is dropped too: it is the state of the row, not part of the call.
 */
export const toolCallFromMessage = (message: {
  plugin?: (ChatPluginPayload & { id?: string }) | null;
  tool_call_id?: string | null;
}): ChatToolPayload | undefined => {
  if (!message.plugin) return;

  const { intervention: _intervention, ...call } = message.plugin;
  const id = message.tool_call_id ?? call.id;
  return id ? { ...call, id } : undefined;
};
