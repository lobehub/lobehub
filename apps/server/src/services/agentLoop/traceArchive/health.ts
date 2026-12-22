import { TRPCError } from '@trpc/server';

import type { LobeChatDatabase } from '@/database/type';
import { hostPhase } from '@/server/utils/loopHostObservation';

import { readSegment, SegmentDigestError, type TraceObjects } from './codec';

// Distinct from producer gaps, which a storage retry cannot repair.
// Public step numbers are zero based. The stored value never includes a
// provider error, an object path or content from the affected object.
const prefix = 'unavailable trace steps ';
export function unavailableSteps(reason: string | null) {
  if (!reason?.startsWith(prefix)) return [];
  return reason.slice(prefix.length).split(',').map(Number);
}
function permanent(error: unknown) {
  if (!(error instanceof Error)) return false;
  if (
    error instanceof SegmentDigestError ||
    error.name === 'NoSuchKey' ||
    error.name === 'FileTooLargeError'
  )
    return true;
  const code = (error as NodeJS.ErrnoException).code ?? '';
  return (
    code === 'Z_BUF_ERROR' || code === 'ERR_BUFFER_TOO_LARGE' || code.startsWith('ZSTD_error_')
  );
}

export async function readPublishedSegment(
  _db: LobeChatDatabase,
  objects: TraceObjects,
  operationId: string,
  key: string,
  root: string,
) {
  try {
    return await readSegment(objects, key, root);
  } catch (error) {
    if (!permanent(error)) throw error;
    return hostPhase('trace.integrity', async () => {
      // The host cannot rewrite an immutable manifest on a read error.
      console.error('loop.trace.integrity', { operationId });
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'A stored trace segment is missing or corrupt',
      });
    });
  }
}
