import debug from 'debug';
import type { Context } from 'hono';
import { z } from 'zod';

import { getServerDB } from '@/database/core/db-adaptor';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { AiAgentService } from '@/server/services/aiAgent';
import { completeShell } from '@/server/services/goAgentRuntime/turn/deviceResult';
import { isTurn } from '@/server/services/goAgentRuntime/turn/identity';
import { turnServices } from '@/server/services/goAgentRuntime/turn/services';

import { resolveOperationOwner } from './resolveOperationOwner';

const log = debug('lobe-server:agent:device-tool-completion');

const DeviceToolCompletionBodySchema = z.object({
  deviceId: z.string().min(1),
  /** The gateways send it for a call that the Go engine itself made. */
  dispatchId: z.string().min(1).optional(),
  operationId: z.string().min(1),
  result: z.object({
    content: z.string().nullable().optional(),
    error: z.unknown().optional(),
    executionTimeMs: z.number().nonnegative().optional(),
    state: z.record(z.string(), z.any()).optional(),
    success: z.boolean(),
  }),
  toolCallId: z.string().min(1),
  /** The principal the gateway dispatched the call under: one of the two. */
  userId: z.string().optional(),
  workspaceId: z.string().optional(),
});

/**
 * One info line per completion the server did not take, so production logs show
 * which operations and calls a 503/404 burst involves. Ids and the reason only —
 * never the result content.
 */
const logUndelivered = (
  status: 404 | 503,
  operationId: string,
  toolCallId: string,
  reason: string,
) => {
  console.info(
    `[agent/device-tool-completion] not delivered (status=${status}, operationId=${operationId}, toolCallId=${toolCallId}, reason=${reason})`,
  );
};

const toErrorPayload = (error: unknown) => {
  if (error === undefined || error === null) return undefined;
  if (typeof error === 'string') return { message: error, type: 'device_error' };
  if (typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string')
    return error as { message: string; type?: string };
  return { message: String(error), type: 'device_error' };
};

/**
 * Receive the late, final result of a device tool call — a shell command the
 * device kept watching after its `runCommand` reply — relayed by the device
 * gateway, and resume the operation parked on it.
 *
 * Auth: `deviceGatewayServiceAuth` on the route. The gateway only forwards a
 * completion for a call the server registered, and reports the principal it
 * dispatched under; that principal must own the operation, so one account's
 * device cannot complete another account's run.
 *
 * Responses map to the gateway's ack: 2xx → `delivered`, 4xx → `rejected`,
 * 5xx → `retry` (the device resends). Delivery is idempotent: the backfill is
 * `onlyIfEmpty` and the resume is CAS-guarded.
 */
export async function deviceToolCompletion(c: Context): Promise<Response> {
  let parsed;
  try {
    parsed = DeviceToolCompletionBodySchema.safeParse(await c.req.json());
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }
  if (!parsed.success) {
    return c.json({ error: 'Invalid body', issues: parsed.error.issues }, 400);
  }

  const { dispatchId, operationId, result, toolCallId, userId, workspaceId } = parsed.data;

  try {
    const serverDB = await getServerDB();
    const owner = await resolveOperationOwner(serverDB, operationId);
    if (!owner) {
      log('No owner for operation %s', operationId);
      return c.json({ error: 'Unknown operation' }, 404);
    }

    const principalMatches = workspaceId
      ? owner.workspaceId === workspaceId
      : !!userId && owner.userId === userId;
    if (!principalMatches) {
      log('Principal mismatch for operation %s (tool=%s)', operationId, toolCallId);
      return c.json({ error: 'Operation does not belong to this device principal' }, 403);
    }

    const completed = {
      content: result.content ?? null,
      error: toErrorPayload(result.error),
      executionTimeMs: result.executionTimeMs,
      state: result.state,
      success: result.success,
      toolCallId,
    };
    // Nobody waits for it without the Go engine, and the device must not send it for ever.
    if (isTurn(operationId) && !readGoAgentRuntimeDeployment()) {
      logUndelivered(404, operationId, toolCallId, 'no_go_engine');
      return c.json({ error: 'Operation is not waiting for this result' }, 404);
    }
    const outcome = isTurn(operationId)
      ? await completeShell(turnServices(serverDB), operationId, { ...completed, dispatchId })
      : await new AiAgentService(serverDB, owner.userId, {
          includeShareVisitor: Boolean(owner.streamOwnerUserId),
          workspaceId: owner.workspaceId,
        }).completeDeferredShell({ operationId, result: completed });

    log('op=%s tool=%s handled=%s', operationId, toolCallId, String(outcome.handled));

    if (!outcome.handled && outcome.reason === 'placeholder_missing') {
      // The park writes the placeholder right after the device's `runCommand`
      // reply returns, so a command that ends at once can report first. Ask for
      // a resend instead of acknowledging away the only copy of the answer.
      // Only reached while a step that can still park this call is running,
      // and for at most `DEFERRED_SHELL_MISS_GRACE_MS` per call (see
      // `checkDeferredShellWait`): past it the answer is `not_awaiting` →
      // 404, so a call no step parked stops being resent.
      logUndelivered(503, operationId, toolCallId, outcome.reason);
      return c.json({ error: 'Placeholder is not ready', retryable: true }, 503);
    }

    if (!outcome.handled && outcome.reason === 'placeholder_gone') {
      // The tool message was deleted (or left this run's scope) before the
      // result landed. Permanent: answer 4xx so the gateway acks `rejected` and
      // the device stops resending — a 5xx here kept it retrying until expiry.
      logUndelivered(404, operationId, toolCallId, outcome.reason);
      return c.json({ error: 'Tool message no longer exists', reason: outcome.reason }, 404);
    }

    if (!outcome.handled && outcome.reason === 'not_awaiting') {
      // No placeholder, and nothing can write one any more: the run is gone or
      // over, or no step is running that could park this call (it never parked,
      // or died mid-park), or steps keep running but none parked this call in
      // the grace window (`wait_expired`). Permanent, like `placeholder_gone` —
      // a 503 here kept the device resending until expiry.
      logUndelivered(404, operationId, toolCallId, `${outcome.reason}:${outcome.wait}`);
      return c.json(
        {
          error: 'Operation is not waiting for this result',
          reason: outcome.reason,
          wait: outcome.wait,
        },
        404,
      );
    }

    // `not_deferred_shell`: the call was never parked (the server answered it
    // with the `shell_id` instead). Acknowledge so the device stops resending.
    return c.json(outcome);
  } catch (error) {
    console.error('[agent/device-tool-completion] delivery failed:', error);
    return c.json({ error: error instanceof Error ? error.message : 'Internal error' }, 500);
  }
}
