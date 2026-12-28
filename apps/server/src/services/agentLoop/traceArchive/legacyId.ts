import { createHash } from 'node:crypto';

import { isGoOperation } from '@lobechat/const/operationId';

type Scope = { userId: string; workspaceId?: string | null };
/** What `legacyTraceId` adds to the ID of the operation. */
const suffix = /_v(\d+)_[0-9a-f]{24}$/;

export const legacyTraceOperation = (id: string) => {
  const operationId = id.replace(suffix, '');
  return operationId !== id && isGoOperation(operationId) ? operationId : undefined;
};

/**
 * Old clients treat only op_*_agt_*_tpc_* as remote. They key a plaintext
 * file cache solely by that string. Separate the cache key by viewer and by how
 * far the operation got, without exposing a user id. This id conveys no
 * authority.
 *
 * @param progress grows while the operation goes on.
 */
export function legacyTraceId(scope: Scope, operation: { id: string }, progress: number) {
  if (
    !isGoOperation(operation.id) ||
    !operation.id.includes('_agt_') ||
    !operation.id.includes('_tpc_') ||
    !Number.isSafeInteger(progress) ||
    progress <= 0
  )
    return;
  const viewer = createHash('sha256')
    .update(JSON.stringify([scope.workspaceId ?? null, scope.userId]))
    .digest('hex')
    .slice(0, 24);
  const id = [operation.id, 'v' + progress, viewer].join('_');
  // Leave space for the .json extension on older clients.
  return id.length <= 250 ? id : undefined;
}

/** Whether the list showed this ID to the same viewer, now or earlier. */
export function isLegacyTraceId(id: string, scope: Scope, operation: { id: string }) {
  const progress = Number(suffix.exec(id)?.[1]);
  return legacyTraceId(scope, operation, progress) === id;
}
