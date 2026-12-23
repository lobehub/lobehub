import { redisService } from '@/server/services/redis';

import {
  createFollowUpModeResolver,
  headEntryFollowUpMode,
} from '../../aiAgent/steerQueue/entryFollowUpMode';
import {
  type HeteroSteerDelivery,
  renewHeteroSteers,
  returnHeteroSteer,
  takeHeteroSteer,
} from '../../aiAgent/steerQueue/hetero';
import {
  reportHeteroControlResult,
  takeHeteroControl,
} from '../../aiAgent/steerQueue/heteroControl';
import { fenced, type LockedTurn } from '../state';
import { type ExternalInput, scrubText } from './wire';

type Poll = Extract<ExternalInput, { mode: 'steer' | 'returnSteer' | 'steerControl' }>;

/** The device host has already checked this dispatch, producer, session,
 * actor, and operation. Never accept a queue scope from the subprocess. */
export async function pollSteering({ db, row, state }: LockedTurn, body: Poll) {
  if (state.child || !row.topicId) fenced();
  // A visitor's follow-ups wait in their own browser, never in this queue.
  if (state.agentShare) return body.mode === 'steer' ? { message: null } : undefined;
  const operationId = row.id;
  if (body.mode === 'returnSteer') {
    await returnHeteroSteer(operationId, body.messageId);
    return;
  }
  if (body.mode === 'steerControl') {
    const report =
      body.report.status === 'error'
        ? { ...body.report, error: scrubText(body.report.error) }
        : body.report;
    await reportHeteroControlResult(operationId, body.controlId, report);
    return;
  }
  const scope = { userId: row.userId, topicId: row.topicId, threadId: row.threadId };
  await renewHeteroSteers(operationId);
  const control = body.acceptsControl ? await takeHeteroControl(operationId) : undefined;
  if (control) return { control, message: null };
  if (body.holdSteer) return { message: null };
  const resolveMode = createFollowUpModeResolver(db, row.userId);
  const head = await headEntryFollowUpMode(scope, operationId);
  if (!head || (await resolveMode(head)) !== 'steer') return { message: null };
  const message = await takeHeteroSteer(
    { db, userId: row.userId, workspaceId: row.workspaceId },
    {
      acceptsImages: body.acceptsImages,
      acceptsImageAttachments: body.acceptsImageAttachments,
      agentId: row.agentId,
      operationId,
      resolveMode,
      scope,
    },
  );
  return { message: message ?? null };
}

/** The transcript transaction must succeed before the replay releases its
 * Redis lease. A failed acknowledgement is retried on terminal drain. */
export async function confirmSteers(operationId: string, ids: string[]) {
  if (!ids.length) return;
  const queue = redisService.steerQueue;
  const held = await queue.listHeteroDeliveries<HeteroSteerDelivery>(operationId);
  for (const id of ids) {
    const delivery = held[id];
    if (!delivery) continue;
    await queue.confirmWritten(delivery.scope, delivery.entryIds ?? [delivery.entryId]);
    await queue.removeHeteroDelivery(operationId, id);
  }
}
