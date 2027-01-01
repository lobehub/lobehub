import { ChatErrorType, RequestTrigger } from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { holdAgentRunFee, settleAgentRunFee } from '@/business/server/agent-run/runFee';
import { startAgentRunMeter } from '@/business/server/agent-run/runMeter';
import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { AgentModel } from '@/database/models/agent';
import type { LobeChatDatabase } from '@/database/type';
import { router } from '@/libs/trpc/lambda';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';
import { endRunMeter, signalRunMeter } from '@/server/services/agentRuntime/runMeterReport';
import {
  endExternalRunSlot,
  signalExternalRunSlot,
} from '@/server/services/agentRuntime/runSlotReport';
import {
  acquireAgentRunSlot,
  cancelRunSlotWaiter,
  rebindAgentRunSlot,
} from '@/server/services/agentRuntime/runSlots';
import { holdUntilSettled } from '@/server/utils/scheduleAfterResponse';

import { resolveHeteroTopicWorkspace } from './guards';
import { aiAgentBaseProcedure } from './procedures';

/**
 * Run ids this router mints; clients know them as `feeId`. The start time is
 * part of the id, so `finish` measures the run's duration on the server instead of trusting the client,
 * and the prefix keeps `finish` from settling the fee of a server-dispatched
 * run (whose holder is its operation id).
 */
const LOCAL_HETERO_RUN_FEE_ID = /^local_hetero_(\d+)_[\w-]+$/;

const mintLocalHeteroRunFeeId = () => `local_hetero_${Date.now()}_${nanoid()}`;

const localRunInput = z.object({
  agentId: z.string().min(1).optional(),
  /** The external agent's type, such as `claude-code`. */
  agentType: z.string().min(1).max(64).optional(),
  topicId: z.string().min(1).optional(),
});

const beginLocalRunInput = localRunInput.extend({
  /** When true, entitled plans return `{ queued: true }` instead of throwing 429. */
  allowQueue: z.boolean().optional(),
  /** Stable holder id across queued retries so the caller keeps its FIFO waiter position. */
  holderId: z.string().regex(LOCAL_HETERO_RUN_FEE_ID).optional(),
  /** Epoch ms when the caller entered the queue. */
  waitingSince: z.number().int().positive().optional(),
});

interface LocalRunContext {
  serverDB: LobeChatDatabase;
  userId: string;
  workspaceId?: string | null;
}

/**
 * A measured run adds hours to its Workspace, so reporting its start takes what
 * starting a run there takes. The later reports only reach a run the caller
 * started.
 */
const localRunStartProcedure = aiAgentBaseProcedure.use(withScopedPermission('message:create'));

/**
 * The Workspace the run belongs to, taken from its topic rather than from the
 * client, once the caller may use the agent there.
 */
const resolveLocalRunWorkspace = async (
  ctx: LocalRunContext,
  { agentId, topicId }: z.infer<typeof localRunInput>,
) => {
  const workspaceId = topicId
    ? await resolveHeteroTopicWorkspace({
        db: ctx.serverDB,
        requestedWorkspaceId: ctx.workspaceId,
        topicId,
        userId: ctx.userId,
      })
    : ctx.workspaceId;
  await assertCanUseWorkspaceAgent({ agentId, db: ctx.serverDB, userId: ctx.userId, workspaceId });
  return workspaceId;
};

/** The agent to record: `use` vouches for a Workspace one, ownership for a personal one. */
const resolveMeteredAgent = async (
  ctx: LocalRunContext,
  agentId: string | undefined,
  workspaceId: string | null | undefined,
) => {
  if (!agentId || workspaceId) return agentId;
  return (await new AgentModel(ctx.serverDB, ctx.userId).existsById(agentId)) ? agentId : undefined;
};

/**
 * Starts measuring a run that is about to spawn its CLI, so it works from here
 * on. Not waited for: Desktop starts a run without its fee when `begin` is slow.
 */
const startLocalRunMeter = (
  ctx: LocalRunContext,
  input: z.infer<typeof localRunInput>,
  run: { operationId: string; workspaceId?: string | null },
) => {
  // Without the Workspace in the request its permission was not checked.
  if (run.workspaceId && !ctx.workspaceId) return;

  const start = async () =>
    startAgentRunMeter({
      agentId: await resolveMeteredAgent(ctx, input.agentId, run.workspaceId),
      operationId: run.operationId,
      provider: input.agentType,
      runtime: 'local',
      state: 'working',
      topicId: input.topicId,
      trigger: RequestTrigger.Chat,
      userId: ctx.userId,
      workspaceId: run.workspaceId,
    });
  holdUntilSettled(
    start().catch((error) => {
      console.error('[localHeteroRun] startAgentRunMeter failed', { error, ...run });
    }),
  );
};

/**
 * Takes a slot under the Workspace's concurrency cap for a run about to spawn
 * its CLI. Like the server's own admission, a fresh send past the cap is
 * refused and a continuation is only counted. A personal run takes none: the
 * personal cap leaves external agents out.
 */
const takeLocalRunSlot = async (
  ctx: LocalRunContext,
  run: {
    allowQueue?: boolean;
    enforce: boolean;
    operationId: string;
    waitingSince?: Date;
    workspaceId?: string | null;
  },
): Promise<'acquired' | 'queued'> => {
  // Later reports name the Workspace by the request, so a run without it there could not free
  // its slot.
  if (!run.workspaceId || !ctx.workspaceId) return 'acquired';
  const { acquired, queueable } = await acquireAgentRunSlot({
    enforce: run.enforce,
    holderId: run.operationId,
    owner: { userId: ctx.userId, workspaceId: run.workspaceId },
    ...(run.allowQueue && run.waitingSince && { waitingSince: run.waitingSince }),
  });
  if (acquired) return 'acquired';
  if (run.allowQueue && queueable) return 'queued';
  throw new TRPCError({
    code: 'TOO_MANY_REQUESTS',
    message: ChatErrorType.AgentConcurrencyLimitExceeded,
  });
};

/**
 * Run fee, run time and concurrency slot of an external agent (Claude Code, Codex, …) Desktop
 * spawns on the user's own machine. That run never passes through `execAgent`, so Desktop
 * reports it here: `begin` before spawning the CLI (`measure` when it continues
 * a run that already held a fee), `heartbeat` while it runs, `finish` once it ends.
 *
 * The caller decides which runs hold a fee (the same exemptions as
 * `shouldHoldRunFee`: continuations and sub-agents do not). A Workspace run is
 * exempt from the fee here, resolved from the topic rather than taken from the
 * client, but its time is measured like any other.
 * A client that never calls `finish` leaves the hold and the slot to expire on their own.
 */
export const localHeteroRunFeeRouter = router({
  /**
   * Holds the fee and takes the slot. A deployment that refuses an unfunded fee
   * or a run past its Workspace's cap throws, and Desktop then does not start
   * the CLI. A run that carries no fee gets an id too: settling an id that holds
   * nothing is a no-op, and the id is what its time is measured under.
   */
  beginLocalHeteroRunFee: localRunStartProcedure
    .input(beginLocalRunInput)
    .mutation(async ({ input, ctx }) => {
      const workspaceId = await resolveLocalRunWorkspace(ctx, input);
      const waiterId = input.holderId ?? mintLocalHeteroRunFeeId();
      const slot = await takeLocalRunSlot(ctx, {
        allowQueue: input.allowQueue,
        enforce: true,
        operationId: waiterId,
        waitingSince: input.waitingSince ? new Date(input.waitingSince) : new Date(),
        workspaceId,
      });
      if (slot === 'queued') {
        return { feeId: waiterId, queued: true as const };
      }
      // When a queued waiter is admitted after waiting, mint a fresh fee id so
      // its embedded timestamp reflects execution start rather than queue entry,
      // and rebind the Redis concurrency slot onto that new id.
      let feeId = waiterId;
      if (input.holderId) {
        feeId = mintLocalHeteroRunFeeId();
        if (workspaceId && ctx.workspaceId) {
          await rebindAgentRunSlot({ userId: ctx.userId, workspaceId }, waiterId, feeId);
        }
      }
      if (!workspaceId) await holdAgentRunFee({ holderId: feeId, userId: ctx.userId });
      startLocalRunMeter(ctx, input, { operationId: feeId, workspaceId });
      return { feeId, queued: false as const };
    }),

  /** Removes a desktop local CLI waiter entry when the user stops while queued. */
  cancelLocalHeteroRunWaiter: aiAgentBaseProcedure
    .input(z.object({ feeId: z.string().regex(LOCAL_HETERO_RUN_FEE_ID) }))
    .mutation(async ({ input, ctx }) => {
      if (ctx.workspaceId) {
        await cancelRunSlotWaiter(
          { userId: ctx.userId, workspaceId: ctx.workspaceId },
          input.feeId,
        );
      }
      return { success: true as const };
    }),

  /**
   * Starts measuring a run that continues one which already held a fee, and
   * holds none. Its own endpoint, so a server that predates it refuses the call
   * instead of charging the continuation.
   */
  measureLocalHeteroRun: localRunStartProcedure
    .input(localRunInput)
    .mutation(async ({ input, ctx }) => {
      const workspaceId = await resolveLocalRunWorkspace(ctx, input);
      const feeId = mintLocalHeteroRunFeeId();
      await takeLocalRunSlot(ctx, { enforce: false, operationId: feeId, workspaceId });
      startLocalRunMeter(ctx, input, { operationId: feeId, workspaceId });
      return { feeId };
    }),

  /**
   * Says the run is still going, about once a minute and whenever it starts or
   * stops waiting for an answer from the user.
   */
  heartbeatLocalHeteroRun: aiAgentBaseProcedure
    .input(
      z.object({
        feeId: z.string().regex(LOCAL_HETERO_RUN_FEE_ID),
        /** The CLI asked the user something and has no answer yet. */
        waiting: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const signal = {
        operationId: input.feeId,
        state: input.waiting ? ('waiting' as const) : ('working' as const),
        userId: ctx.userId,
      };
      await Promise.all([
        signalRunMeter(signal),
        signalExternalRunSlot({ ...signal, workspaceId: ctx.workspaceId }),
      ]);
      return { success: true as const };
    }),

  /** Charges or gives back the fee by the run's end reason, as `settleAgentRunFee` rules. */
  finishLocalHeteroRunFee: aiAgentBaseProcedure
    .input(
      z.object({
        /**
         * How long the run lasted when it ended, as Desktop saw it. Cleanup after a
         * stop (persisting, closing the CLI) can take seconds, so the time of this
         * call overstates a stopped run. It can only shorten the duration the
         * server measures.
         */
        durationMs: z.number().int().nonnegative().optional(),
        feeId: z.string().regex(LOCAL_HETERO_RUN_FEE_ID),
        reason: z.enum(['done', 'error', 'interrupted']),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const startedAt = Number(LOCAL_HETERO_RUN_FEE_ID.exec(input.feeId)![1]);
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      const durationMs = Math.min(elapsedMs, input.durationMs ?? elapsedMs);
      // Beside the fee, which must settle even when measuring is slow.
      holdUntilSettled(
        endRunMeter({
          endedAt: new Date(startedAt + durationMs),
          operationId: input.feeId,
          reason: input.reason,
          userId: ctx.userId,
        }),
      );
      await endExternalRunSlot({
        operationId: input.feeId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      await settleAgentRunFee({
        durationMs,
        operationId: input.feeId,
        reason: input.reason,
        userId: ctx.userId,
      });
      return { success: true as const };
    }),
});
