import type { ConversationContext, UIChatMessage } from '@lobechat/types';

import { isLocalOnlyMessage } from './localMessages';

type BranchScope = Pick<ConversationContext, 'topicId' | 'threadId' | 'isNew'>;
type Row = Pick<UIChatMessage, 'id' | 'metadata' | 'parentId' | 'role' | 'topicId' | 'threadId'>;

const sameBranch = (row: Row, context: BranchScope) =>
  row.topicId === context.topicId && (row.threadId ?? null) === (context.threadId ?? null);

/** Recovered task callbacks can sit after the active branch. Never reply to
 * those supplemental cards, or to an unpersisted local-only notification. */
export function renderedTail(messages: readonly UIChatMessage[]) {
  return messages.findLast((row) => row.role !== 'taskCallback' && !isLocalOnlyMessage(row));
}

/** Only resolve rows in the selected, rendered branch. A thread can display
 * inherited rows from its parent, and a newly minted ID can still be local. */
export function visibleLoopBranch(
  messages: readonly UIChatMessage[],
  rendered: readonly UIChatMessage[],
  context: BranchScope,
  liveOperation?: string,
) {
  if (!context.topicId || context.isNew) return {};
  const rows = new Map<string, UIChatMessage>();
  let liveInHistory = false;
  for (const row of messages) {
    if (
      !sameBranch(row, context) ||
      (row.role !== 'user' && row.role !== 'assistant') ||
      isLocalOnlyMessage(row) ||
      !row.id ||
      row.id.startsWith('tmp_')
    )
      continue;
    rows.set(row.id, row);
    if (liveOperation && row.metadata?.operationId === liveOperation) liveInHistory = true;
  }

  let operationId: string | undefined;
  let visibleLive = false;
  const visit = (id: string) => {
    const row = rows.get(id);
    if (!row) return;
    if (row.role === 'assistant' && !row.metadata?.copied && row.metadata?.operationId) {
      operationId ??= row.metadata.operationId;
      if (row.metadata.operationId === liveOperation) visibleLive = true;
    }
  };
  for (let i = rendered.length - 1; i >= 0; i--) {
    const node = rendered[i];
    if (isLocalOnlyMessage(node)) continue;
    if (node.role === 'assistantGroup' && node.children?.length) {
      for (let j = node.children.length - 1; j >= 0; j--) visit(node.children[j].id);
    } else if (node.role === 'assistant' || node.role === 'user') visit(node.id);
    if (operationId && (!liveInHistory || visibleLive)) break;
  }
  // A live run can arrive before its placeholder. Once its row is known, a
  // hidden sibling's live stream must not overwrite the selected preview.
  const live = liveOperation && (!liveInHistory || visibleLive) ? liveOperation : undefined;
  return { operationId: live ?? operationId };
}
