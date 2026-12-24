import { createHash } from 'node:crypto';

type Scope = { userId: string; workspaceId?: string | null };
export const legacyTraceOperation = (id: string) => /^op_go_[0-9a-f]{32}(?=_)/.exec(id)?.[0];

/**
 * Old clients treat only op_*_agt_*_tpc_* as remote. They key a plaintext
 * file cache solely by that string. Separate the cache key by viewer and by how
 * far the operation got, without exposing a user id. This id conveys no
 * authority.
 *
 * @param progress grows while the operation goes on.
 */
export function legacyTraceId(
  scope: Scope,
  operation: { id: string; agentId?: string | null },
  topicId: string | null | undefined,
  progress: number,
) {
  if (
    !/^op_go_[0-9a-f]{32}$/.test(operation.id) ||
    !operation.agentId ||
    !/^agt_[\w-]+$/.test(operation.agentId) ||
    !topicId ||
    !/^tpc_[\w-]+$/.test(topicId) ||
    !Number.isSafeInteger(progress) ||
    progress <= 0
  )
    return;
  const viewer = createHash('sha256')
    .update(JSON.stringify([scope.workspaceId ?? null, scope.userId]))
    .digest('hex')
    .slice(0, 24);
  const id = [operation.id, operation.agentId, topicId, 'v' + progress, viewer].join('_');
  // Leave space for the .json extension on older clients.
  return id.length <= 250 ? id : undefined;
}

/** Whether the list showed this ID to the same viewer, now or earlier. */
export function isLegacyTraceId(
  id: string,
  scope: Scope,
  operation: { id: string; agentId?: string | null; topicId?: string | null },
) {
  const progress = Number(/_v(\d+)_[0-9a-f]{24}$/.exec(id)?.[1]);
  return legacyTraceId(scope, operation, operation.topicId, progress) === id;
}
