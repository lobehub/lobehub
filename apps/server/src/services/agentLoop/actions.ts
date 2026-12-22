import { createHmac, timingSafeEqual } from 'node:crypto';

import { create, toBinary } from '@bufbuild/protobuf';
import { isTodoMutationCall, TOOL_CALL_BURST_LIMIT } from '@lobechat/agent-runtime';
import type { LoopActionDecision } from '@lobechat/types';
import Ajv from 'ajv';
import { eq } from 'drizzle-orm';

import { requestReviews, resolveReview } from '@/database/models/agentTurn/approvals';
import { type BuiltinEvidence } from '@/database/models/agentTurn/toolRequests';
import {
  changeTool,
  completeTool,
  dispatchKey,
  expireTools,
  registeredTools,
  registerTools,
  toolResults,
} from '@/database/models/agentTurn/toolRequests';
import { DeviceModel } from '@/database/models/device';
import type { LobeChatDatabase } from '@/database/type';
import type { McpAppResult } from '@/libs/mcp/catalog';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type ClaimRequest,
  ClaimRequestSchema,
  ClaimResponseSchema,
  ProposalSchema,
  type Receipt,
  ReceiptSchema,
  type RecordReceiptRequest,
  RecordReceiptResponseSchema,
  type RegisterRequest,
  RegisterRequestSchema,
  RegisterResponseSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { VersionsSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { checkParents, validateGroup } from './actionDependencies';
import { asAction, lockAction, type StoredAction } from './actionState';
import { change } from './controlReceipt';
import { scheduleDeadlines } from './deadlines';
import { enqueueChild } from './delivery';
import { deviceArguments } from './deviceArguments';
import { deviceSkill } from './deviceSkill';
import { DeviceSkillGrant } from './deviceSkillArchives';
import { verifyDelegation } from './external/plan';
import { validateExternalReceipt } from './external/terminal';
import { FileVersionBatch, requireResourceVersion } from './fileVersion';
import { appendCommand, replay, scheduleCommand } from './inbox';
import {
  assertEpoch,
  decode,
  encode,
  fenced,
  invalid,
  type LockedTurn,
  reused,
  revoked,
  sha256,
} from './state';
import { acceptAfterSeal } from './successor';
import { closeToolCard } from './toolHistory';
import { retainApp } from './toolSessions/app';
import {
  assertStillAuthorized,
  controlledTurn,
  readCurrentPlanBundle,
  writeState,
} from './transaction';
import {
  assertWorkspaceDeviceGrant,
  grantableDeviceTool,
  isDeviceFileWrite,
  workspaceDeviceFeature,
} from './workspaceDevice';

export function parseArgs(value: string, schema: string) {
  try {
    const args = JSON.parse(value);
    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      !new Ajv({ strict: false, validateFormats: false }).validate(JSON.parse(schema), args)
    )
      invalid();
  } catch {
    invalid();
  }
}

export function grantFor(config: LoopDeployment, action: StoredAction) {
  return createHmac('sha256', config.LOOP_SERVICE_TOKEN)
    .update(
      JSON.stringify([
        'lobehub.loop.v1.action',
        config.LOOP_DEPLOYMENT_ID,
        action.ownerTurn,
        action.id,
        action.claimDigest,
        action.claimedEpoch,
        action.dispatchId,
        action.expiresAt?.getTime(),
        ...(action.resourceVersion ? [action.resourceVersion] : []),
      ]),
    )
    .digest('base64url');
}
export function verifyGrant(config: LoopDeployment, action: StoredAction, grant: string) {
  const expected = Buffer.from(grantFor(config, action)),
    actual = Buffer.from(grant);
  if (!action.claimId || actual.length !== expected.length || !timingSafeEqual(actual, expected))
    revoked();
}

/** File metadata is read only after a complete authorization pass. Never
 * hold a database transaction or turn lock across a device round trip. */
export async function registerActionGroup(
  db: LobeChatDatabase,
  config: LoopDeployment,
  request: RegisterRequest,
) {
  const batch = new FileVersionBatch();
  const enter = (files: FileVersionBatch) =>
    controlledTurn(
      db,
      config,
      request.turnId,
      {
        kind: 'register',
        id: request.turnId + '/' + request.registrationId,
        digest: sha256(toBinary(RegisterRequestSchema, request)),
      },
      (turn) => prepareRegistration(turn, request, files),
    );
  const first = await enter(batch);
  if (first) return first;
  const confirmed = await enter(await batch.read(config));
  if (!confirmed) revoked();
  return confirmed;
}

/** Callers that already hold a lock can register ordinary tools only. */
export async function register(turn: LockedTurn, request: RegisterRequest) {
  const response = await prepareRegistration(turn, request);
  if (!response) revoked();
  return response;
}

async function prepareRegistration(
  turn: LockedTurn,
  request: RegisterRequest,
  files?: FileVersionBatch,
) {
  const { db, row, state } = turn;
  const { epoch, proposals, registrationId, versions } = request;
  assertEpoch(state, epoch);
  if (!proposals.length || proposals.length > 256 || !registrationId || registrationId.length > 512)
    invalid();
  validateGroup(proposals);
  const digest = sha256(toBinary(RegisterRequestSchema, request));
  const prior = await db.select().from(registeredTools(row.id, registrationId));
  if (prior.length) {
    const existing = new Map(prior.map((item) => [item.id, item]));
    if (
      prior.length !== proposals.length ||
      prior.some((item) => item.registrationDigest !== digest)
    )
      reused();
    return create(RegisterResponseSchema, {
      actions: proposals.map((p) => asAction(existing.get(p.actionId)!)),
    });
  }
  if (state.stopRequested) fenced();
  await assertStillAuthorized(turn);
  const { plan, sources } = await readCurrentPlanBundle(turn);
  if (proposals.length > TOOL_CALL_BURST_LIMIT) invalid();
  if (state.external) {
    if (
      proposals.length !== 1 ||
      proposals[0].iterationNo !== 1 ||
      proposals[0].target !== state.external.deviceId ||
      !plan.budget ||
      proposals[0].deadlineMs > plan.budget.deadlineMs
    )
      revoked();
    verifyDelegation(plan, row.id, proposals[0].call);
    const group = registeredTools(row.id);
    const [previous] = await db.select({ id: group.id }).from(group).limit(1);
    if (previous) reused();
  } else if (plan.delegatedCall) revoked();
  if (
    !versions ||
    !plan.versions ||
    encode(VersionsSchema, versions) !== encode(VersionsSchema, plan.versions)
  )
    fenced();
  const writes: Array<{
    index: number;
    tool: (typeof plan.tools)[number];
    wire: string;
  }> = [];
  let counters: Record<string, number> | undefined;
  let orderedGroup = false;
  let todoCallStreak = state.todoCallStreak ?? 0;
  const values = proposals.map((proposal, index) => {
    const { actionId, call, definitionVersion, dispatchId, deadlineMs } = proposal;
    if (
      !actionId ||
      actionId.length > 512 ||
      !dispatchId ||
      dispatchId.length > 512 ||
      !call?.id ||
      proposal.originTurn !== row.id ||
      proposal.ownerTurn !== row.id ||
      deadlineMs <= BigInt(Date.now()) ||
      deadlineMs > BigInt(Number.MAX_SAFE_INTEGER) ||
      sha256(call.argumentsJson) !== Buffer.from(proposal.argsDigest).toString('hex')
    )
      invalid();
    const tool = plan.tools.find((item) => item.name === call.name);
    if (
      !tool ||
      tool.target !== proposal.target ||
      tool.version !== definitionVersion ||
      proposal.deviceOwnerId !== tool.deviceOwnerId
    )
      revoked();
    if (
      proposal.deviceOwnerId &&
      (!row.workspaceId ||
        state.external ||
        state.agentShare ||
        proposal.deviceOwnerId === row.userId ||
        !plan.features.includes(workspaceDeviceFeature) ||
        !tool.deviceGrantRevision ||
        !grantableDeviceTool(tool))
    )
      revoked();
    parseArgs(call.argumentsJson, tool.schemaJson);
    // This is a reservation under the same lock as the whole group. No
    // count is changed on a duplicate, validation failure or metadata probe.
    let limited = false;
    if (tool.maxCallsPerOperation) {
      const key = sha256(JSON.stringify([tool.namespace, tool.apiName]));
      counters ??= { ...state.toolCallCounts };
      const count = counters[key] ?? 0;
      limited = count >= tool.maxCallsPerOperation;
      if (!limited) counters[key] = count + 1;
    }
    // Count in emission order, before approvals or worker scheduling can
    // reorder completion. An idempotent registration returned above.
    const todo =
      isTodoMutationCall(tool.namespace, tool.apiName) &&
      tool.executor === 'adapter' &&
      tool.scopes[0] === 'builtin' &&
      tool.scopes[1] === 'builtin';
    const precedingTodos = todo ? todoCallStreak : undefined;
    todoCallStreak = todo ? todoCallStreak + 1 : 0;
    if (tool.ordered || tool.serializeBy) orderedGroup = true;
    if (!limited && tool.executor === 'device') {
      const wire = deviceArguments(turn, plan, sources?.deviceDirectory, proposal);
      if (isDeviceFileWrite(tool)) {
        if (!wire || !files) revoked();
        writes.push({ index, tool, wire });
      }
    }
    return {
      todoCallStreak: precedingTodos,
      deadline: new Date(Number(deadlineMs)),
      dispatchId,
      executor: tool.executor,
      id: actionId,
      originTurn: row.id,
      ownerTurn: row.id,
      proposal: encode(ProposalSchema, proposal),
      registrationDigest: digest,
      registrationId,
      resourceVersion: null as null | string,
      status: limited
        ? ('limited' as const)
        : tool.approvalRequired
          ? ('pending' as const)
          : ('approved' as const),
      version: 1,
      waitInTurn: tool.waitInTurn,
    };
  });
  if (
    orderedGroup &&
    proposals.some((p, i) => i > 0 && proposals[i - 1].call!.index >= p.call!.index)
  )
    invalid();
  if (files && writes.length) {
    for (const { index, tool, wire } of writes)
      values[index].resourceVersion =
        (await files.prepare(turn, tool, proposals[index], wire, digest)) ?? null;
    if (files.needed) return;
  }
  const inserted = await registerTools(db, row, values);
  turn.controlChanged = true;
  if (inserted.length !== proposals.length) reused();
  await requestReviews(
    db,
    row,
    values.flatMap((v, i) =>
      v.status === 'pending'
        ? [
            {
              actionId: v.id,
              registrationDigest: digest,
              deadline: v.deadline,
              iterationNo: proposals[i].iterationNo,
              apiName: proposals[i].call!.name,
              callId: proposals[i].call!.id,
            },
          ]
        : [],
    ),
  );
  await scheduleDeadlines(turn, values);
  await writeState(
    turn,
    {
      ...state,
      ...(counters && { toolCallCounts: counters }),
      todoCallStreak: todoCallStreak || undefined,
    },
    inserted.length,
  );
  const index = new Map(inserted.map((item) => [item.id, item]));
  return create(RegisterResponseSchema, {
    actions: values.map((item) => asAction(index.get(item.id)!)),
  });
}

export async function claimForWorker(
  db: LobeChatDatabase,
  config: LoopDeployment,
  request: ClaimRequest,
) {
  const skill = new DeviceSkillGrant(db);
  const result = await controlledTurn(
    db,
    config,
    request.turnId,
    change('claim', request.actionId + '/' + request.claimId, request),
    (turn) => claim(turn, config, request, false, skill),
  );
  return skill.attach(result);
}

export async function claim(
  turn: LockedTurn,
  config: LoopDeployment,
  request: ClaimRequest,
  browser = false,
  skill?: DeviceSkillGrant,
) {
  const { db, row, state } = turn;
  if (browser) {
    if (state.phase === 'committed' || state.phase === 'queued' || request.executor !== 'browser')
      fenced();
  } else {
    assertEpoch(state, request.epoch);
    if (request.executor === 'browser') revoked();
  }
  if (state.stopRequested) fenced();
  if (!request.claimId || request.claimId.length > 512) invalid();
  const stored = await lockAction(turn, request.actionId);
  const proposal = decode(ProposalSchema, stored.proposal);
  const { plan, sources } = await readCurrentPlanBundle(turn);
  const definition = plan.tools.find((item) => item.name === proposal.call?.name);
  if (state.external) verifyDelegation(plan, row.id, proposal.call);
  if (
    !definition ||
    definition.version !== proposal.definitionVersion ||
    definition.deviceOwnerId !== proposal.deviceOwnerId ||
    request.executor !== stored.executor ||
    request.target !== proposal.target ||
    !Buffer.from(proposal.argsDigest).equals(request.argsDigest)
  )
    revoked();
  await assertStillAuthorized(turn);
  if (stored.executor === 'device') {
    const device = new DeviceModel(db, row.userId, row.workspaceId ?? undefined);
    const visible = row.workspaceId
      ? await device.findWorkspaceDeviceById(proposal.target)
      : await device.findPersonalByDeviceId(proposal.target);
    if (!visible || !config.LOOP_DEVICE_RECEIPT_TOKEN || !config.LOOP_DEVICE_GATEWAY_URL) revoked();
    if (proposal.deviceOwnerId) {
      if (
        !plan.features.includes(workspaceDeviceFeature) ||
        state.external ||
        state.agentShare ||
        visible.userId !== proposal.deviceOwnerId ||
        visible.visibility !== 'public'
      )
        revoked();
      await assertWorkspaceDeviceGrant(db, row, definition, proposal);
    } else if (visible.userId !== row.userId || definition.deviceGrantRevision) revoked();
  }
  const claimDigest = sha256(toBinary(ClaimRequestSchema, request));
  const response = (action: StoredAction, duplicate: boolean) =>
    create(ClaimResponseSchema, {
      action: asAction(action),
      alreadyDispatched: duplicate && !!action.dispatchedAt,
      dispatchId: stored.dispatchId,
      expiresAtMs: BigInt(action.expiresAt!.getTime()),
      grant: grantFor(config, action),
      deviceArgumentsJson:
        stored.executor === 'device' && !duplicate
          ? deviceArguments(
              turn,
              plan,
              sources?.deviceDirectory,
              proposal,
              isDeviceFileWrite(definition)
                ? requireResourceVersion(stored.resourceVersion)
                : undefined,
            )
          : undefined,
    });
  const now = new Date();
  if (stored.claimId) {
    if (stored.claimId !== request.claimId || stored.claimDigest !== claimDigest) reused();
    if (!stored.expiresAt || stored.expiresAt <= now) fenced();
    return response(stored, true);
  }
  if (
    stored.status !== 'approved' ||
    request.version !== BigInt(stored.version) ||
    stored.deadline <= now
  )
    fenced();
  await checkParents(db, stored, proposal, definition, plan.tools);
  if (deviceSkill(definition)) {
    if (!skill) revoked();
    await skill.capture(turn, plan, definition, sources);
  }
  const updated = await changeTool(
    db,
    stored.id,
    {
      claimedEpoch: state.epoch,
      claimId: request.claimId,
      claimDigest,
      status: 'claimed',
      updatedAt: now,
      dispatchedAt: ['device', 'browser'].includes(stored.executor) ? now : null,
      expiresAt: new Date(
        Math.min(
          stored.deadline.getTime(),
          Date.now() + Math.max(60_000, Number(definition.timeoutMs)),
        ),
      ),
      version: stored.version + 1,
    },
    row.id,
  );
  turn.controlChanged = true;
  return response(updated, false);
}

export async function decide(
  turn: LockedTurn,
  actionId: string,
  input: LoopActionDecision,
  actorId: string,
) {
  const { db, row, state } = turn;
  const digest = sha256(JSON.stringify([actionId, input, actorId]));
  const prior = await replay(turn, input.commandId, digest);
  if (prior) return { eventId: undefined, result: prior };
  if (state.stopRequested) fenced();
  await assertStillAuthorized(turn);
  const action = await lockAction(turn, actionId);
  if (action.executor === 'device' && input.decision === 'approve') {
    const { plan, sources } = await readCurrentPlanBundle(turn);
    const proposal = decode(ProposalSchema, action.proposal);
    deviceArguments(turn, plan, sources?.deviceDirectory, proposal);
    const definition = plan.tools.find((item) => item.name === proposal.call?.name);
    if (!definition) revoked();
    if (
      isDeviceFileWrite(definition) &&
      input.resourceVersion !== requireResourceVersion(action.resourceVersion)
    )
      fenced();
    if (proposal.deviceOwnerId) {
      await assertWorkspaceDeviceGrant(db, turn.row, definition, proposal);
    }
  }
  if (
    action.status !== 'pending' ||
    action.version !== input.version ||
    action.deadline <= new Date()
  )
    fenced();
  if (!(await resolveReview(db, row, actorId, action, input))) fenced();
  const updated = await changeTool(
    db,
    actionId,
    {
      status: input.decision === 'approve' ? 'approved' : 'rejected',
      version: action.version + 1,
      updatedAt: new Date(),
    },
    row.id,
  );
  const command = create(CommandSchema, {
    action: asAction(updated),
    actorId,
    commandId: input.commandId,
    kind: 'decision',
    text: input.text,
  });
  if (state.phase === 'committed' && updated.status === 'rejected')
    await closeToolCard(turn, updated);
  return state.phase === 'committed'
    ? acceptAfterSeal(turn, command, digest)
    : appendCommand(turn, command, digest);
}

export function makeReceipt(
  actionId: string,
  dispatchId: string,
  receiptId: string,
  status: string,
  resultJson: string,
  startedAtMs: number,
  finishedAtMs: number,
) {
  return create(ReceiptSchema, {
    actionId,
    dispatchId,
    receiptId,
    status,
    resultJson,
    resultDigest: Buffer.from(sha256(resultJson), 'hex'),
    startedAtMs: BigInt(startedAtMs),
    finishedAtMs: BigInt(finishedAtMs),
  });
}

// The transport receipt id and timings can differ for the same effect.
// The authenticated PG receipt remains authoritative for executor-specific
// canonicalization and dispatch ownership.
export function receiptChange(
  actionId: string,
  body?: { dispatchId: string; status: string; resultJson: string },
) {
  if (!body) invalid();
  const { dispatchId, status, resultJson } = body;
  let value;
  try {
    value = JSON.parse(resultJson);
  } catch {
    invalid();
  }
  const content = typeof value?.success === 'boolean' ? canonicalDevice(value) : resultJson;
  return { ...change('receipt', dispatchId, actionId, dispatchId, status, content), finish: true };
}

function canonicalDevice(value: Record<string, unknown>) {
  return JSON.stringify([value.success, value.content, value.error, value.state], (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

export async function record(
  turn: LockedTurn,
  stored: StoredAction,
  receipt: Receipt,
  app?: McpAppResult,
  inline?: { epoch: bigint; signal: AbortSignal },
  evidence?: BuiltinEvidence,
) {
  const { db, row, state } = turn;
  const { resultJson, status, receiptId, dispatchId } = receipt;
  if (
    dispatchId !== stored.dispatchId ||
    stored.id !== receipt.actionId ||
    !receiptId ||
    receiptId.length > 512 ||
    (status !== 'completed' &&
      status !== 'failed' &&
      status !== 'cancelled' &&
      status !== 'unknown') ||
    Buffer.from(receipt.resultDigest).toString('hex') !== sha256(resultJson)
  )
    invalid();
  if (state.external) await validateExternalReceipt(turn, dispatchId, status, resultJson);
  let canonical = resultJson;
  try {
    const value = JSON.parse(resultJson);
    if (stored.executor === 'device') {
      // The direct reply and gateway callback can serialize the same fields
      // in different orders and observe different network timings.
      if (!value || typeof value.success !== 'boolean') invalid();
      canonical = canonicalDevice(value);
    }
  } catch {
    invalid();
  }
  const digest = sha256(JSON.stringify([dispatchId, stored.id, status, canonical]));
  const [prior] = await db
    .select({ seq: toolResults.acceptedSeq, digest: toolResults.digest })
    .from(toolResults)
    .where(eq(toolResults.dispatchKey, dispatchKey(dispatchId)));
  if (prior) {
    if (prior.digest !== digest) reused();
    return {
      response: create(RecordReceiptResponseSchema, {
        acceptedSeq: BigInt(prior.seq),
        duplicate: true,
        ownerTurn: row.id,
        version: BigInt(stored.version),
      }),
    };
  }
  // A stop or timeout cannot retract a request already sent to a device.
  // A matching, authenticated final receipt is still useful evidence, but
  // it must never reopen an interrupted turn or wake its successor.
  const evidenceOnly = !!state.stopRequested || stored.status === 'unknown';
  if (
    !stored.dispatchedAt ||
    (stored.status !== 'claimed' && stored.status !== 'unknown') ||
    (evidenceOnly && (!stored.claimId || !stored.claimDigest || stored.claimedEpoch == null))
  )
    fenced();
  if (app && !evidenceOnly && status === 'completed') await retainApp(turn, stored, app);
  turn.controlChanged = true;
  const encoded = encode(ReceiptSchema, receipt);
  const updated = await changeTool(
    db,
    stored.id,
    {
      status,
      version: stored.version + 1,
      updatedAt: new Date(),
    },
    row.id,
  );
  const command = create(CommandSchema, {
    action: asAction(updated),
    commandId: 'receipt:' + dispatchId,
    kind: 'receipt',
  });
  // appendCommand persists the cursor in the same transaction as the
  // receipt. Late evidence, replays and failed calls never move it.
  if (
    !evidenceOnly &&
    state.phase !== 'committed' &&
    stored.executor === 'adapter' &&
    status === 'completed' &&
    evidence?.todo
  ) {
    turn.state = { ...state, todoReceiptKey: stored.key };
  }
  const queued = evidenceOnly
    ? { eventId: undefined, result: { acceptedSeq: state.acceptedSeq } }
    : state.phase === 'committed'
      ? await acceptAfterSeal(turn, command, digest)
      : await appendCommand(turn, command, digest, undefined, inline);
  await completeTool(db, row, {
    ...(stored.executor === 'adapter' && status === 'completed' && !evidenceOnly && evidence),
    acceptedSeq: queued.result.acceptedSeq,
    actionId: stored.id,
    digest,
    dispatchId,
    receiptId,
    receipt: encoded,
  });
  return {
    eventId: queued.eventId,
    response: create(RecordReceiptResponseSchema, {
      acceptedSeq: BigInt(queued.result.acceptedSeq),
      ownerTurn: row.id,
      version: BigInt(updated.version),
    }),
  };
}

export async function receive(
  db: LobeChatDatabase,
  config: LoopDeployment,
  input: RecordReceiptRequest,
  app?: McpAppResult,
  adapterStream?: AbortSignal,
  evidence?: BuiltinEvidence,
) {
  const result = await controlledTurn(
    db,
    config,
    input.turnId,
    receiptChange(input.actionId, input.receipt),
    async (turn) => {
      const stored = await lockAction(turn, input.actionId);
      if (!input.receipt || input.epoch !== BigInt(stored.claimedEpoch ?? -1)) fenced();
      verifyGrant(config, stored, input.grant);
      return record(
        turn,
        stored,
        input.receipt,
        app,
        adapterStream ? { epoch: input.epoch, signal: adapterStream } : undefined,
        evidence,
      );
    },
  );
  scheduleCommand(db, config, result.eventId);
  return result.response;
}

export async function expireAction(turn: LockedTurn, ids: string[], parkDeadline = false) {
  const { db, row, state } = turn;
  const expired = await expireTools(db, row.id, ids, parkDeadline);
  for (const action of expired)
    if (action.executor === 'child' && action.dispatchedAt)
      await enqueueChild(turn, action.id, true);
  if (expired.length) turn.controlChanged = true;
  if (state.phase === 'committed') {
    if (expired.length) {
      for (const action of expired) await closeToolCard(turn, action);
      await writeState(turn, {
        ...state,
        pendingCount: Math.max(0, state.pendingCount - expired.length),
      });
    }
    return;
  }
  for (const action of expired) {
    const command = create(CommandSchema, {
      action: asAction(action),
      commandId: 'expire:' + action.id,
      kind: 'expire',
    });
    await appendCommand(turn, command, sha256(command.commandId));
  }
}
