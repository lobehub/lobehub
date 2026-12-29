import { eq, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { RunningTurn } from '@/server/services/aiAgent/steerQueue/eligibility';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

/** What of a request a later message has to agree with (`canJoinTurn`). The device is noted later. */
export const followUpSettingsOf = (
  params: Partial<InternalExecAgentParams>,
  visitor: boolean,
): RunningTurn => ({
  acceptsArtboardWorks: params.acceptsArtboardWorks,
  acceptsFileWorks: params.acceptsFileWorks,
  acceptsImageToolErrorCard: params.acceptsImageToolErrorCard,
  clientProtocol: params.clientProtocol,
  llmExecutor: params.llmExecutor,
  userInterventionConfig: params.userInterventionConfig ?? {
    approvalMode: visitor ? 'manual' : 'headless',
  },
});

/** Notes what a turn goes on with. A setting that is not named stays as it is. */
export async function noteFollowUpSettings(
  db: LobeChatDatabase,
  turnId: string,
  settings: RunningTurn,
) {
  const loop = sql`${agentOperations.metadata} -> 'loop'`;
  // One that is named without a value is not set any more.
  const values = JSON.stringify(
    Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, value ?? null])),
  );
  const next = sql`jsonb_build_object('followUpSettings',
    coalesce(${loop} -> 'followUpSettings', '{}'::jsonb) || ${values}::jsonb)`;
  await db
    .update(agentOperations)
    .set({ metadata: sql`jsonb_set(${agentOperations.metadata}, '{loop}', (${loop}) || ${next})` })
    .where(eq(agentOperations.id, turnId));
}
