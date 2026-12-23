import { toBinary } from '@bufbuild/protobuf';
import { type LoopAttemptTiming, type ModelUsage, ModelUsageSchema } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import {
  type StreamModelRequest,
  StreamModelRequestSchema,
  type TokenUsage,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { VersionsSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { AttemptOutput } from './attemptOutput';
import { completeRequest, modelRequests, registerRequest } from './execution/modelRequests';
import { reconcileUsage } from './lateUsage';
import { readModelChannel } from './modelRoute';
import { switchRoute, unappliedSwitch } from './plan';
import { PlanChanged } from './sources';
import { assertEpoch, encode, fenced, invalid, type LockedTurn, reused, sha256 } from './state';
import {
  assertSourceMessage,
  assertStillAuthorized,
  readCurrentPlan,
  writeState,
} from './transaction';

export function parseUsage(raw?: TokenUsage): ModelUsage | undefined {
  if (!raw) return;
  let usage: ModelUsage;
  try {
    usage = ModelUsageSchema.parse(raw.usageJson ? JSON.parse(raw.usageJson) : {});
  } catch {
    invalid();
  }
  for (const [name, value] of [
    ['totalInputTokens', raw.inputTokens],
    ['totalOutputTokens', raw.outputTokens],
    ['totalTokens', raw.totalTokens],
    ['inputCachedTokens', raw.cacheRead],
    ['inputWriteCacheTokens', raw.cacheWrite],
    ['outputReasoningTokens', raw.reasoningTokens],
  ] as const) {
    if (value === undefined) continue;
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) invalid();
    usage[name] = Number(value);
  }
  return usage;
}

export function sumUsage(values: (ModelUsage | null | undefined)[]) {
  const usage: Record<string, number> = {};
  for (const value of values) {
    if (!value) continue;
    for (const [key, count] of Object.entries(ModelUsageSchema.parse(value))) {
      if (count !== undefined) usage[key] = (usage[key] ?? 0) + count;
    }
  }
  return Object.keys(usage).length ? ModelUsageSchema.parse(usage) : undefined;
}

/** A run that used up its steps or its time still answers once, without tools.
 * The worker ends such a request with the notice that says so. */
export const isClosing = ({ messages, plan }: StreamModelRequest) =>
  plan?.tools.length === 0 && messages.at(-1)?.role === 'system';

/** Admission precedes dispatch. Both request and attempt identities are fenced.
 * Absence of a completion receipt does not authorize another provider call. */
export async function reserveAttempt(turn: LockedTurn, input: StreamModelRequest) {
  if (turn.state.external) fenced();
  const { db, row, state } = turn;
  if (state.phase === 'committed' || (!state.branchId && state.phase === 'dispatched')) reused();
  assertEpoch(state, input.epoch);
  if (row.status !== 'running' || !row.topicId || !row.agentId || state.stopRequested) fenced();
  await assertStillAuthorized(turn);
  await assertSourceMessage(turn);
  const plan = state.branchId ? await readCurrentPlan(turn) : undefined;
  const owner = {
    userId: row.userId,
    workspaceId: row.workspaceId,
    shareVisitor: !!state.agentShare,
  };
  let channel: Awaited<ReturnType<typeof readModelChannel>>;
  if (plan) {
    if (unappliedSwitch(turn, plan)) throw new PlanChanged();
    const { route, versions, budget } = plan;
    const closing = isClosing(input);
    if (
      (input.purpose && input.purpose !== 'compaction') ||
      !input.requestKey ||
      input.requestKey.length > 512 ||
      !input.attemptId ||
      input.attemptId.length > 512 ||
      !input.iterationNo ||
      input.iterationNo > (budget?.maxRuns ?? 0) + Number(closing) ||
      !input.planDigest ||
      input.planDigest.length > 256
    )
      invalid();
    if (
      !versions ||
      !input.plan?.versions ||
      !route ||
      input.provider !== route.provider ||
      input.model !== route.model ||
      (!closing && budget?.deadlineMs && budget.deadlineMs <= BigInt(Date.now()))
    )
      fenced();
    if (encode(VersionsSchema, versions) !== encode(VersionsSchema, input.plan.versions))
      throw new PlanChanged();
    channel = await readModelChannel(db, owner, route.provider, route.model);
    if (channel.binding !== route.authorizationRef) {
      // Reauthorize the same logical model on the new channel. Commit its
      // revision before notifying the worker, without reserving an attempt.
      await switchRoute(turn, plan, route.model, route.provider);
      return;
    }
    await registerRequest(turn, {
      attemptId: input.attemptId,
      digest: input.planDigest,
      epoch: state.epoch,
      model: route.model,
      provider: route.provider,
      requestKey: input.requestKey,
      iterationNo: input.iterationNo,
      ...(input.purpose === 'compaction' && { purpose: 'compaction' }),
      status: 'dispatched',
      turnId: row.id,
    });
  } else {
    if (state.inputDigest !== sha256(toBinary(StreamModelRequestSchema, input))) fenced();
    // A queued first-generation turn also needs today's execution-site check.
    channel = await readModelChannel(db, owner, input.provider, input.model);
    await writeState(turn, { ...state, attemptId: input.attemptId, phase: 'dispatched' });
  }
  return {
    agentId: row.agentId,
    agentShare: state.agentShare,
    billingAgentId: state.billingAgentId ?? row.agentId,
    hasHooks: state.hasHooks,
    trigger: state.trigger,
    operationId: row.id,
    topicId: row.topicId,
    userId: row.userId,
    workspaceId: row.workspaceId ?? undefined,
    plan,
    readProviderConfig: channel.read,
    deploymentId: state.deploymentId,
    ...(!plan && state.modelDeployment && { modelDeployment: state.modelDeployment }),
  };
}

/** Evidence is attached to the original attempt, even if its epoch has since
 * expired. It can settle costs but never change the conversation head. */
export async function finalizeAttempt(
  db: LobeChatDatabase,
  input: StreamModelRequest,
  status: 'completed' | 'failed' | 'unknown',
  usage?: TokenUsage,
  upstreamId?: string,
  timing?: LoopAttemptTiming,
  disposition?: string,
  answeredBy?: { model: string; provider: string },
  output?: AttemptOutput,
) {
  const late = await completeRequest(
    db,
    input,
    {
      disposition:
        disposition === 'not_sent' ||
        disposition === 'rejected' ||
        disposition === 'sent' ||
        disposition === 'unknown'
          ? disposition
          : undefined,
      ...(answeredBy && { model: answeredBy.model, provider: answeredBy.provider }),
      status,
      timing,
      usage: parseUsage(usage),
      upstreamId,
    },
    output,
    usage?.evidenceVersion,
  );
  if (late) await reconcileUsage(db, input.turnId, input.attemptId);
}

export async function summarizeAttempts({ db, row }: LockedTurn) {
  const attempts = await modelRequests(db, row.id);
  return {
    attempts: new Map(attempts.map((item) => [item.attemptId, item])),
    needsReconciliation: attempts.some(
      (item) => item.status === 'dispatched' || item.status === 'unknown',
    ),
    usage: sumUsage(attempts.map((item) => item.usage)),
  };
}
