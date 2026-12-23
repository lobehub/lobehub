import { createHash, randomBytes } from 'node:crypto';

import type { AgentInterventionResolutionAction, LoopActionDecision } from '@lobechat/types';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';

import {
  agentInterventionResolutions as decisions,
  agentInterventions as items,
  type NewAgentIntervention,
} from '../../schemas/agentIntervention';
import type { LobeChatDatabase } from '../../type';
import { toolCardId } from './messageLinks';
import { taskId, type TaskOwner, taskScope } from './tasks';

type Owner = TaskOwner & { id: string };
type Approval = {
  actionId: string;
  apiName: string;
  approvalMode?: NewAgentIntervention['approvalMode'];
  callId: string;
  deadline: Date;
  registrationDigest: string;
  iterationNo: number;
};
const key = (operation: string, id: string) => taskId('review', operation, id);
const revision = (actionId: string, digest: string) =>
  createHash('sha256')
    .update(JSON.stringify([actionId, digest]))
    .digest('hex');

// The host owns each decision independently. One sealed item per action keeps
// permission for one tool from authorizing the rest of its parallel group.
// Only notification-safe identifiers belong here. The private proposal is
// read from the original request after an authorization check.
// Returns the batches that are new, so that a retry announces nothing.
export async function requestReviews(db: LobeChatDatabase, owner: Owner, pending: Approval[]) {
  if (!pending.length) return [];
  const values: NewAgentIntervention[] = pending.map((p) => {
    const id = key(owner.id, p.actionId);
    return {
      ...taskScope(owner),
      id,
      operationId: owner.id,
      source: 'go-v1',
      batchId: toolCardId(p.actionId),
      activityKey: id,
      itemCount: 1,
      itemIndex: 0,
      stepIndex: Math.max(0, p.iterationNo - 1),
      sealed: true,
      toolCallId: p.callId,
      interactionKind: 'tool_approval',
      surface: 'binary',
      systemActionEligibility: 'review_only',
      approvalMode: p.approvalMode ?? 'manual',
      allowedActions: ['approve', 'reject_continue'],
      deadline: p.deadline,
      requestRevisionHash: revision(p.actionId, p.registrationDigest),
      reviewTokenHash: randomBytes(32).toString('hex'),
      reviewContext: { title: 'Tool approval' },
      sanitizedRequest: { apiName: p.apiName },
    };
  });
  const created = await db
    .insert(items)
    .values(values)
    .onConflictDoNothing({ target: items.id })
    .returning({ batchId: items.batchId });
  return created.map(({ batchId }) => batchId);
}

/** Whether any of these cards still waits. `AgentInterventionModel` cannot tell:
 * it only reads the sources that its Review page can answer. */
export async function reviewsPending(
  db: LobeChatDatabase,
  operationId: string,
  batchIds: string[],
) {
  const [row] = await db
    .select({ id: items.id })
    .from(items)
    .where(
      and(
        eq(items.operationId, operationId),
        eq(items.source, 'go-v1'),
        eq(items.status, 'pending'),
        inArray(items.batchId, batchIds),
        gt(items.deadline, new Date()),
      ),
    )
    .limit(1);
  return !!row;
}

// The operation and action locks are held by the caller. The decision,
// dispatch authorization and wake command commit in the same transaction.
export async function resolveReview(
  db: LobeChatDatabase,
  owner: Owner,
  actorId: string,
  action: { id: string; registrationDigest: string },
  input: LoopActionDecision,
  resolution: AgentInterventionResolutionAction = input.decision === 'approve'
    ? { type: 'approve' }
    : { type: 'reject_continue', reason: input.text },
) {
  const now = new Date();
  const id = key(owner.id, action.id);
  const hash = revision(action.id, action.registrationDigest);
  const resolutionId = taskId('decision', id, input.commandId);
  await db.insert(decisions).values({
    ...taskScope(owner),
    actorId,
    id: resolutionId,
    resolutionRequestId: resolutionId,
    source: 'go-v1',
    batchId: toolCardId(action.id),
    operationId: owner.id,
    scope: 'single',
    selectedInterventionIds: [id],
    expectedVersions: { [id]: input.version },
    expectedRequestRevisionHashes: { [id]: hash },
    expectedItemCount: 1,
    status: 'published',
    publishedAt: now,
    producerAckAt: null,
    action: resolution,
  });
  const [row] = await db
    .update(items)
    .set({
      status: 'resolved',
      resolutionId,
      version: sql`${items.version}+1`,
      resolvingAt: now,
      publishedAt: now,
      resolvedAt: now,
      producerAckAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(items.id, id),
        eq(items.operationId, owner.id),
        eq(items.userId, owner.userId),
        eq(items.source, 'go-v1'),
        eq(items.requestRevisionHash, hash),
        eq(items.status, 'pending'),
        eq(items.version, input.version),
        gt(items.deadline, now),
      ),
    )
    .returning({ id: items.id });
  return row ? resolutionId : undefined;
}

/** Withdraw every open approval of a turn that ended without its worker. */
export async function closeTurnReviews(db: LobeChatDatabase, turnId: string) {
  const now = new Date();
  await db
    .update(items)
    .set({
      status: 'cancelled',
      version: sql`${items.version}+1`,
      resolvedAt: now,
      updatedAt: now,
    })
    .where(
      and(eq(items.operationId, turnId), eq(items.source, 'go-v1'), eq(items.status, 'pending')),
    );
}

export async function closeReviews(
  db: LobeChatDatabase,
  turnId: string,
  actionIds: string[],
  timeout: boolean,
) {
  if (!actionIds.length) return;
  const now = new Date();
  await db
    .update(items)
    .set({
      status: timeout ? 'timed_out' : 'cancelled',
      version: sql`${items.version}+1`,
      resolvedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(items.operationId, turnId),
        eq(items.source, 'go-v1'),
        eq(items.status, 'pending'),
        inArray(
          items.id,
          actionIds.map((id) => key(turnId, id)),
        ),
      ),
    );
}
