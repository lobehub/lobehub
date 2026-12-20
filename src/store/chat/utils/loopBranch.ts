import type { ConversationContext, UIChatMessage } from '@lobechat/types';

import { isLocalOnlyMessage, LOCAL_MESSAGE_SCOPE } from './localMessages';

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
  creating: (id: string) => boolean,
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
  let parentMessageId: string | undefined;
  let visibleLive = false;
  const visit = (id: string) => {
    const row = rows.get(id);
    if (!row) return;
    if (!parentMessageId && !creating(id)) parentMessageId = id;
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
    if (parentMessageId && operationId && (!liveInHistory || visibleLive)) break;
  }
  // A live run can arrive before its placeholder. Once its row is known, a
  // hidden sibling's live stream must not overwrite the selected preview.
  const live = liveOperation && (!liveInHistory || visibleLive) ? liveOperation : undefined;
  return { parentMessageId, operationId: live ?? operationId };
}

const temporary = (row: Row) =>
  !row.id || row.id.startsWith('tmp_') || row.metadata?.scope === LOCAL_MESSAGE_SCOPE;

const revisionOf = (row: Row) => {
  if (row.role !== 'assistant' || row.metadata?.copied || temporary(row)) return;
  const rev = row.metadata?.loopHistoryRev;
  if (typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 0) return rev;
};

/** The revision covers the topic/thread, not one regenerated answer. Only an
 * explicit persisted branch selection in this same snapshot proves a newer
 * revision is from a different answer. An unseen descendant stays a conflict. */
export function branchPrecondition(
  messages: readonly Row[] | undefined,
  context: BranchScope,
  parentId?: string,
): { historyRev?: number } {
  if (!context.topicId || context.isNew || !parentId || !messages) return {};
  const parent = messages.findLast((row) => row.id === parentId);
  if (!parent || !sameBranch(parent, context)) return {};
  const revision = revisionOf(parent);
  if (revision === undefined) return {};
  const newer = messages.filter(
    (row) => sameBranch(row, context) && (revisionOf(row) ?? -1) > revision,
  );
  if (!newer.length) return { historyRev: revision };

  const byId = new Map<string, Row>();
  const children = new Map<string, string[]>();
  for (const row of messages) {
    if (!sameBranch(row, context) || temporary(row)) continue;
    byId.set(row.id, row);
    if (!row.parentId || row.role === 'tool') continue;
    const siblings = children.get(row.parentId) ?? [];
    siblings.push(row.id);
    children.set(row.parentId, siblings);
  }
  const excluded = new Set<string>();
  const selected = new Set<string>();
  let child: Row | undefined = parent;
  while (child?.parentId && !selected.has(child.id)) {
    selected.add(child.id);
    const ancestor = byId.get(child.parentId);
    const index = ancestor?.metadata?.activeBranchIndex;
    const siblings = children.get(child.parentId);
    if (typeof index === 'number' && siblings?.[index] === child.id) {
      for (const id of siblings) if (id !== child.id) excluded.add(id);
    }
    child = ancestor;
  }
  if (child && selected.has(child.id)) return { historyRev: revision };
  let current = revision;
  for (const row of newer) {
    const path = new Set<string>();
    let id: string | null | undefined = row.id;
    while (id && !excluded.has(id) && !path.has(id) && !selected.has(id)) {
      path.add(id);
      id = byId.get(id)?.parentId;
    }
    if (!id || !excluded.has(id)) return { historyRev: revision };
    for (const item of path) excluded.add(item);
    current = Math.max(current, revisionOf(row)!);
  }
  return { historyRev: current };
}
