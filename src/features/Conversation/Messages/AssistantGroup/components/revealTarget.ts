import type { ChatToolPayload } from '@lobechat/types';

import type { GroupChainInput } from './groupChain';
import type { GroupRenderSegment } from './segments';
import type { RenderableAssistantContentBlock } from './types';

export interface RevealTarget {
  messageId: string;
  nonce: number;
}

const toolsContainMessage = (tools: ChatToolPayload[] | undefined, messageId: string): boolean =>
  tools?.some((tool) => tool.result_msg_id === messageId) ?? false;

export const blockContainsMessage = (
  block: Pick<RenderableAssistantContentBlock, 'council' | 'id' | 'tools'>,
  messageId: string,
): boolean =>
  block.id === messageId ||
  toolsContainMessage(block.tools, messageId) ||
  block.council?.some((member) => member.id === messageId) === true;

export const chainContainsMessage = (chain: GroupChainInput, messageId: string): boolean =>
  chain.id === messageId || chain.blocks.some((block) => blockContainsMessage(block, messageId));

export const segmentsContainMessage = (
  segments: GroupRenderSegment[],
  messageId: string,
): boolean =>
  segments.some((segment) =>
    segment.kind === 'workflow'
      ? segment.blocks.some((block) => blockContainsMessage(block, messageId))
      : blockContainsMessage(segment.block, messageId),
  );

export const findRevealBlockIndex = (
  blocks: Pick<RenderableAssistantContentBlock, 'council' | 'id' | 'tools'>[],
  messageId: string | undefined,
): number | undefined => {
  if (!messageId) return undefined;
  const index = blocks.findIndex((block) => blockContainsMessage(block, messageId));
  return index >= 0 ? index : undefined;
};
