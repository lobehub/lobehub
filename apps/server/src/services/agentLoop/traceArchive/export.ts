import type { AgentTraceOperation } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import type { LobeChatDatabase } from '@/database/type';

import { archiveRoot } from './codec';
import { activeHead } from './read';

/** A URL may be signed only for an export Go has finished publishing. */
export async function exportTrace(db: LobeChatDatabase, op: AgentTraceOperation, revision: number) {
  const { head, root } = await activeHead(db, op.id);
  if (
    root !== archiveRoot(JSON.stringify([op.workspaceId, op.userId]), op.id) ||
    head.revision !== revision ||
    !head.exportKey
  )
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'No verified trace export for this version',
    });
  return head.exportKey;
}
