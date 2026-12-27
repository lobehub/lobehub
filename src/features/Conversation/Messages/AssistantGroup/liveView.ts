import { getBuiltinLiveView } from '@lobechat/builtin-tools/portals';
import type { BuiltinLiveView, ChatToolPayloadWithResult } from '@lobechat/types';
import { safeParsePartialJSON } from '@lobechat/utils/safeParseJSON';

import type { RenderableAssistantContentBlock } from './components/types';

export interface LiveViewCall {
  /** The assistant message the call belongs to. */
  messageId: string;
  tool: ChatToolPayloadWithResult;
}

/** Where a call can be watched. Failed and refused calls have nothing to show. */
export const resolveLiveView = (tool: ChatToolPayloadWithResult): BuiltinLiveView | undefined => {
  const resolve = getBuiltinLiveView(tool.identifier);
  if (!resolve || tool.result?.error || tool.intervention?.status === 'rejected') return;
  return resolve({
    apiName: tool.apiName,
    arguments: safeParsePartialJSON(tool.arguments) ?? {},
    state: tool.result?.state,
  });
};

/** The latest call of a workflow that can be watched. */
export const findLiveViewCall = (
  blocks: RenderableAssistantContentBlock[],
): LiveViewCall | undefined => {
  for (const block of blocks.toReversed()) {
    const tool = block.tools?.findLast((item) => !!resolveLiveView(item));
    if (tool) return { messageId: block.id, tool };
  }
};
