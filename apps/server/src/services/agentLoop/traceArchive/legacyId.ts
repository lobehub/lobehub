import { createHash } from 'node:crypto';

type Scope = { userId: string; workspaceId?: string | null };
type Trace = { covered: number; state: string; version: number };

export const legacyTraceOperation = (id: string) => /^op_go_[0-9a-f]{32}(?=_)/.exec(id)?.[0];

/**
 * Old clients treat only op_*_agt_*_tpc_* as remote. They key a plaintext
 * file cache solely by that string. Separate the cache key by publication
 * and viewer without exposing a user id. This id conveys no authority.
 */
export function legacyTraceId(
  scope: Scope,
  operation: { id: string; agentId?: string | null },
  topicId: string | null | undefined,
  trace: Trace,
) {
  if (
    !/^op_go_[0-9a-f]{32}$/.test(operation.id) ||
    !operation.agentId ||
    !/^agt_[\w-]+$/.test(operation.agentId) ||
    !topicId ||
    !/^tpc_[\w-]+$/.test(topicId) ||
    !Number.isSafeInteger(trace.version) ||
    trace.version <= 0 ||
    !trace.covered ||
    !['recording', 'ready'].includes(trace.state)
  )
    return;
  const viewer = createHash('sha256')
    .update(JSON.stringify([scope.workspaceId ?? null, scope.userId]))
    .digest('hex')
    .slice(0, 24);
  const id = [operation.id, operation.agentId, topicId, 'v' + trace.version, viewer].join('_');
  // Leave space for the .json extension on older clients.
  return id.length <= 250 ? id : undefined;
}
