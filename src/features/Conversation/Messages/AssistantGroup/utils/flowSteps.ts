import type { AssistantContentBlock, ChatToolPayloadWithResult } from '@lobechat/types';

import { LOADING_FLAT } from '@/const/message';

import { isLiveViewTool } from '../toolRenderRules';

const runIdOf = (tool: ChatToolPayloadWithResult): string | undefined =>
  isLiveViewTool(tool)
    ? (tool.result?.state as { flow?: { runId?: string } } | undefined)?.flow?.runId
    : undefined;

const isSilent = (content?: string | null): boolean => !content?.trim() || content === LOADING_FLAT;

/**
 * Whether a block only sends the next step of a run that an earlier block of the
 * turn already shows. The run has one card, so such a block has nothing to say.
 */
export const continuesFlowRun = (
  block: Pick<AssistantContentBlock, 'content' | 'id' | 'tools'>,
  turn: Pick<AssistantContentBlock, 'id' | 'tools'>[] | undefined,
): boolean => {
  if (!block.tools?.length || !isSilent(block.content)) return false;
  const runIds = block.tools.map(runIdOf);
  if (runIds.some((runId) => !runId)) return false;

  const position = turn?.findIndex((item) => item.id === block.id) ?? -1;
  if (position <= 0) return false;
  const shown = new Set(turn!.slice(0, position).flatMap((item) => item.tools?.map(runIdOf) ?? []));
  return runIds.every((runId) => shown.has(runId));
};
