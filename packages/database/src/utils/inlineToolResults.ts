type ResultRow = {
  id: string;
  parentId: string | null;
  role: string;
  threadId: string | null;
  toolCallId?: string | null;
};

/**
 * The selected branch already owns its parent chain. Some transports store
 * parallel results as inline children, others chain the results together.
 * Only supplement missing calls within this exchange. Call IDs can repeat
 * in any other exchange. A declared result row must match exactly.
 */
export function selectInlineToolResults<T extends ResultRow>(
  assistant: { id: string; threadId: string | null; tools: unknown },
  retained: readonly T[],
  candidates: readonly T[],
): T[] {
  if (!Array.isArray(assistant.tools) || assistant.tools.length <= retained.length) return [];
  const expected = new Map<string, string | undefined>();
  for (const call of assistant.tools) {
    if (typeof call?.id !== 'string' || !call.id || expected.has(call.id)) return [];
    expected.set(call.id, call.result_msg_id || undefined);
  }

  const parents = new Set([assistant.id]);
  const matches = (row: T) => {
    const id = row.toolCallId;
    return (
      row.role === 'tool' &&
      row.threadId === assistant.threadId &&
      !!id &&
      expected.has(id) &&
      (!expected.get(id) || expected.get(id) === row.id)
    );
  };
  for (const row of retained) {
    if (!matches(row) || !row.parentId || !parents.has(row.parentId)) return [];
    parents.add(row.id);
    expected.delete(row.toolCallId!);
  }

  const children = new Map<string, T[]>();
  for (const row of candidates) {
    if (!row.parentId || parents.has(row.id) || !matches(row)) continue;
    const siblings = children.get(row.parentId);
    if (siblings) siblings.push(row);
    else children.set(row.parentId, [row]);
  }
  // Discover conflicts before admitting any result. In particular, neither
  // of two competing results nor descendants of a rejected row may leak in.
  const reachable: T[] = [];
  const byCall = new Map<string, T | null>();
  const pending = new Set(parents);
  for (const parent of pending) {
    for (const row of children.get(parent) ?? []) {
      if (pending.has(row.id)) continue;
      pending.add(row.id);
      reachable.push(row);
      const call = row.toolCallId!;
      byCall.set(call, byCall.has(call) ? null : row);
    }
  }

  return reachable.filter((row) => {
    if (!parents.has(row.parentId!) || byCall.get(row.toolCallId!) !== row) return false;
    parents.add(row.id);
    return true;
  });
}
