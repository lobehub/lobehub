import { and, eq, isNull, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import {
  liveOperationSource,
  loopAccessNotRevoked,
  withoutLoopShare,
} from '@/database/utils/operationSource';

import type { LockedTurn, Scope } from './state';

export type HistoryOwner = Scope & {
  topicId: string;
  agentShare?: LockedTurn['state']['agentShare'];
};
export function historyAccess(scope: HistoryOwner) {
  return and(
    liveOperationSource(),
    eq(agentOperations.userId, scope.userId),
    eq(agentOperations.topicId, scope.topicId),
    scope.workspaceId
      ? eq(agentOperations.workspaceId, scope.workspaceId)
      : isNull(agentOperations.workspaceId),
    loopAccessNotRevoked(),
    scope.agentShare
      ? sql`${agentOperations.metadata}->'loop'->'agentShare' = ${JSON.stringify(scope.agentShare)}::jsonb`
      : withoutLoopShare(),
  );
}
