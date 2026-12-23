import { createHmac, timingSafeEqual } from 'node:crypto';

import { create, toBinary } from '@bufbuild/protobuf';
import { isTodoMutationCall, TOOL_CALL_BURST_LIMIT } from '@lobechat/agent-runtime';
import type { LoopActionDecision } from '@lobechat/types';

import { requestReviews } from '@/database/models/agentTurn/approvals';
import { DeviceModel } from '@/database/models/device';
import type { LobeChatDatabase } from '@/database/type';
import type { McpAppResult } from '@/libs/mcp/catalog';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type ClaimRequest,
  ClaimRequestSchema,
  ClaimResponseSchema,
  type Proposal,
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
import { type Plan, VersionsSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { normalizeExecutionError } from '../toolExecution/normalizeExecutionError';
import { checkParents, validateGroup } from './actionDependencies';
import { asAction, lockAction, type StoredAction } from './actionState';
import { announceApprovals } from './approvalNotice';
import { childTime, timedOutChild } from './childLimits';
import { cancelDeadline, scheduleDeadlines } from './deadlines';
import { enqueueChild } from './delivery';
import { deviceArguments, deviceSearchDenial } from './deviceArguments';
import { describeDeviceTimeout, describeMissingDevice } from './deviceFailure';
import { deviceSkill } from './deviceSkill';
import { DeviceSkillGrant } from './deviceSkillArchives';
import { connection, records } from './execution';
import {
  type BuiltinEvidence,
  changeTool,
  completeTool,
  expireTools,
  type ExpiryMode,
  listTurnTools,
  registeredTools,
  registerTools,
  unresolved,
} from './execution/toolRequests';
import { verifyDelegation } from './external/plan';
import { validateExternalReceipt } from './external/terminal';
import { FileVersionBatch, requireResourceVersion } from './fileVersion';
import { appendCommand } from './inbox';
import { evaluateIntervention } from './intervention';
import { change } from './mutation';
import { visitorAccess } from './shareTools';
import { refreshedPlan } from './sourceRefresh';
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
import { checkArguments } from './toolArguments';
import { closeToolCard, finishToolCard, openToolCard } from './toolCard';
import { notices } from './toolNotices';
import { keptContent, type KeptResult, prepareReceipt, withResult } from './toolResult';
import { retainApp } from './toolSessions/app';
import { executionTime } from './toolTime';
import {
  assertStillAuthorized,
  controlledTurn,
  readCurrentPlanBundle,
  readPlan,
  readPlanBundle,
  withLockedTurn,
  writeState,
} from './transaction';
import { acknowledge, claim as claimWork, retry, schedule } from './work';
import {
  assertWorkspaceDeviceGrant,
  grantableDeviceTool,
  holdsWorkspaceDeviceGrant,
  isDeviceFileWrite,
  workspaceDeviceFeature,
} from './workspaceDevice';

export { decide } from './successor';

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

export async function prepareRegistration(
  turn: LockedTurn,
  request: RegisterRequest,
  files?: FileVersionBatch,
  beforeCards?: () => Promise<void>,
) {
  const { db, row, state } = turn;
  const { epoch, proposals, registrationId, versions } = request;
  assertEpoch(state, epoch);
  if (!proposals.length || proposals.length > 256 || !registrationId || registrationId.length > 512)
    invalid();
  validateGroup(proposals);
  const digest = sha256(
    toBinary(RegisterRequestSchema, create(RegisterRequestSchema, { registrationId, proposals })),
  );
  const prior = await registeredTools(db, row.id, registrationId);
  if (prior.length) {
    const existing = new Map(prior.map((item) => [item.id, item]));
    if (
      prior.length !== proposals.length ||
      prior.some((item) => item.registrationDigest !== digest)
    )
      reused();
    await beforeCards?.();
    if (
      prior.some(
        (item) =>
          item.status === 'pending' || item.status === 'limited' || item.status === 'rejected',
      )
    )
      await ensureReviews(
        turn,
        proposals.map((p) => existing.get(p.actionId)!),
        request,
      );
    return create(RegisterResponseSchema, {
      actions: proposals.map((p) =>
        asAction(existing.get(p.actionId)!, existing.get(p.actionId)!.receipt),
      ),
    });
  }
  if (state.stopRequested) fenced();
  await assertStillAuthorized(turn);
  const { plan, sources, previous } = await refreshedPlan(turn);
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
    if ((await registeredTools(db, row.id)).length) reused();
  } else if (plan.delegatedCall) revoked();
  if (!versions || !plan.versions) invalid();
  // The worker can hold an older plan than this one. Each call names the exact
  // definition the model saw, so only calls to a replaced tool are affected.
  // A delegate keeps the plan it was started with.
  if (state.external && encode(VersionsSchema, versions) !== encode(VersionsSchema, plan.versions))
    fenced();
  const writes: Array<{
    index: number;
    tool: (typeof plan.tools)[number];
    wire: string;
  }> = [];
  let counters: Record<string, number> | undefined;
  let orderedGroup = false;
  let todoCallStreak = state.todoCallStreak ?? 0;
  const values = await Promise.all(
    proposals.map(async (proposal, index) => {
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
      const job = {
        deadline: new Date(Number(deadlineMs)),
        dispatchId,
        id: actionId,
        originTurn: row.id,
        ownerTurn: row.id,
        proposal: encode(ProposalSchema, proposal),
        registrationDigest: digest,
        registrationId,
        resourceVersion: null as null | string,
        tool: tool && { apiName: tool.apiName, namespace: tool.namespace },
        version: 1,
      };
      // Answer an unusable call instead of failing the group. Other calls
      // continue and the model can correct this one in its next request.
      const refuse = (reason: { content: string; error: Record<string, unknown> }) => {
        if (state.external) revoked();
        todoCallStreak = 0;
        return {
          ...job,
          blockedContent: reason.content,
          blockedError: reason.error,
          executor:
            (tool ?? previous?.tools.find((item) => item.name === call.name))?.executor ?? '',
          status: 'rejected' as const,
          waitInTurn: false,
        };
      };
      if (!tool && !definitionVersion && !proposal.target) {
        const message = `The tool "${call.name}" does not exist in this conversation, so nothing was executed. Call one of the available tools instead.`;
        return refuse({ content: message, error: { code: 'TOOL_NOT_FOUND', message } });
      }
      if (
        !tool ||
        tool.target !== proposal.target ||
        tool.version !== definitionVersion ||
        proposal.deviceOwnerId !== tool.deviceOwnerId
      )
        return refuse({
          content: notices.changed,
          error: { code: 'TOOL_CHANGED', message: notices.changed },
        });
      if (
        proposal.deviceOwnerId &&
        (!row.workspaceId ||
          state.external ||
          proposal.deviceOwnerId === row.userId ||
          !plan.features.includes(workspaceDeviceFeature) ||
          !tool.deviceGrantRevision ||
          !grantableDeviceTool(tool))
      )
        revoked();
      const { args, error } = checkArguments(call.argumentsJson, tool.schemaJson);
      if (error)
        return refuse({
          content: error.content,
          error: normalizeExecutionError(
            { code: error.code, message: error.message },
            error.content,
          ),
        });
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
      let denial: ReturnType<typeof deviceSearchDenial>;
      if (!limited && tool.executor === 'device') {
        const wire = deviceArguments(turn, plan, sources?.deviceDirectory, proposal);
        if (wire) denial = deviceSearchDenial(tool, args, sources?.deviceDirectory?.path);
        if (isDeviceFileWrite(tool)) {
          if (!wire || !files) revoked();
          writes.push({ index, tool, wire });
        }
      }
      return {
        ...job,
        todoCallStreak: precedingTodos,
        executor: tool.executor,
        ...(limited
          ? {
              status: 'limited' as const,
              blockedContent:
                'This tool reached its call limit. Use existing results or choose a different tool.',
            }
          : (denial ?? (await evaluateIntervention(plan, tool, call, turn)))),
        waitInTurn: tool.waitInTurn,
      };
    }),
  );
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
  await beforeCards?.();
  const inserted = await registerTools(db, row, values);
  if (inserted.length !== proposals.length) reused();
  await scheduleDeadlines(turn, values);
  await writeState(
    turn,
    {
      ...turn.state,
      ...(counters && { toolCallCounts: counters }),
      todoCallStreak: todoCallStreak || undefined,
    },
    inserted.length,
  );
  const index = new Map(inserted.map((item) => [item.id, item]));
  await ensureReviews(
    turn,
    values.map((v) => index.get(v.id)!),
    request,
  );
  return create(RegisterResponseSchema, {
    actions: values.map((item) => asAction(index.get(item.id)!)),
  });
}

async function ensureReviews(turn: LockedTurn, values: StoredAction[], request: RegisterRequest) {
  const { db, row } = turn;
  const { proposals } = request;
  const pending = values.flatMap((v, i) =>
    v.status === 'pending'
      ? [
          {
            actionId: v.id,
            registrationDigest: v.registrationDigest,
            deadline: v.deadline,
            iterationNo: proposals[i].iterationNo,
            apiName: proposals[i].call!.name,
            callId: proposals[i].call!.id,
            approvalMode: v.approvalMode,
          },
        ]
      : [],
  );
  const cards = values.filter((v) => ['pending', 'limited', 'rejected'].includes(v.status));
  if (!cards.length) return;
  const { plan } = await readPlanBundle(turn);
  const waiting: Parameters<typeof announceApprovals>[1] = [];
  for (const value of cards) {
    const { call, definitionVersion } = decode(ProposalSchema, value.proposal);
    const tool = plan.tools.find((t) => t.name === call?.name && t.version === definitionVersion);
    await openToolCard(turn, value, tool);
    if (value.status === 'pending') waiting.push({ actionId: value.id, name: call!.name, tool });
  }
  announceApprovals(turn, waiting, await requestReviews(db, row, pending));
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

function findDevice({ db, row }: LockedTurn, deviceId: string) {
  const device = new DeviceModel(db, row.userId, row.workspaceId ?? undefined);
  return row.workspaceId
    ? device.findWorkspaceDeviceById(deviceId)
    : device.findPersonalByDeviceId(deviceId);
}

async function deviceAllowed(
  turn: LockedTurn,
  config: LoopDeployment,
  plan: Plan,
  proposal: Proposal,
) {
  const { db, row, state } = turn;
  const visible = await findDevice(turn, proposal.target);
  const definition = plan.tools.find((item) => item.name === proposal.call?.name);
  if (
    !visible ||
    !definition ||
    !config.LOOP_DEVICE_RECEIPT_TOKEN ||
    !config.LOOP_DEVICE_GATEWAY_URL
  )
    return false;
  if (!proposal.deviceOwnerId)
    return visible.userId === row.userId && !definition.deviceGrantRevision;
  return (
    plan.features.includes(workspaceDeviceFeature) &&
    !state.external &&
    visible.userId === proposal.deviceOwnerId &&
    visible.visibility === 'public' &&
    (await holdsWorkspaceDeviceGrant(db, row, definition, proposal))
  );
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
  // A changed permission closes the calls it affects before any is claimed.
  const { plan, sources } = await refreshedPlan(turn);
  const stored = await lockAction(turn, request.actionId);
  const proposal = decode(ProposalSchema, stored.proposal);
  // Report the closed call. The caller has nothing to dispatch, and an error
  // here would end a turn which can continue without this result.
  const refused = (action: StoredAction) =>
    create(ClaimResponseSchema, {
      action: asAction(action),
      alreadyDispatched: true,
      dispatchId: stored.dispatchId,
      expiresAtMs: BigInt(action.deadline.getTime()),
    });
  if (
    !stored.dispatchedAt &&
    ['cancelled', 'expired', 'rejected'].includes(stored.status) &&
    BigInt(stored.version) > request.version
  )
    return refused(stored);
  const definition = plan.tools.find((item) => item.name === proposal.call?.name);
  if (state.external) verifyDelegation(plan, row.id, proposal.call);
  if (
    !definition ||
    (request.dispatchId && request.dispatchId !== proposal.dispatchId) ||
    definition.version !== proposal.definitionVersion ||
    definition.deviceOwnerId !== proposal.deviceOwnerId ||
    request.executor !== stored.executor ||
    request.target !== proposal.target ||
    !Buffer.from(proposal.argsDigest).equals(request.argsDigest)
  )
    revoked();
  await assertStillAuthorized(turn);
  if (
    (stored.executor === 'device' && !(await deviceAllowed(turn, config, plan, proposal))) ||
    !(await visitorAccess(turn, definition, sources)).allowed
  ) {
    if (state.external || stored.status !== 'approved') revoked();
    // Only this call lost its access. Close it, or it would stay open for a day.
    const [closed] = await expireAction(turn, [stored.id], {
      mode: 'all',
      notice: notices.changed,
    });
    return refused(closed);
  }
  const claimDigest = sha256(toBinary(ClaimRequestSchema, request));
  const response = (action: StoredAction, duplicate: boolean, deviceArgumentsJson?: string) =>
    create(ClaimResponseSchema, {
      action: asAction(action),
      alreadyDispatched: duplicate && !!action.dispatchedAt,
      dispatchId: stored.dispatchId,
      expiresAtMs: BigInt(action.expiresAt!.getTime()),
      grant: grantFor(config, action),
      deviceArgumentsJson,
    });
  const now = new Date();
  if (stored.claimId) {
    if (stored.claimId !== request.claimId || stored.claimDigest !== claimDigest) reused();
    if (!stored.expiresAt || stored.expiresAt <= now) fenced();
    await openToolCard(turn, stored, definition);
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
  // Validate file versions and resolve the scoped device payload before
  // publishing a claim. A later SQL rollback cannot undo a Redis dispatch.
  const deviceArgumentsJson =
    stored.executor === 'device'
      ? deviceArguments(
          turn,
          plan,
          sources?.deviceDirectory,
          proposal,
          isDeviceFileWrite(definition)
            ? requireResourceVersion(stored.resourceVersion)
            : undefined,
        )
      : undefined;
  // The proposal's deadline limits the wait for a decision. The time to run
  // starts now, and nothing after this point uses the earlier limit.
  const limit =
    Date.now() +
    (stored.executor === 'child'
      ? childTime(proposal.call!.argumentsJson)
      : executionTime(definition, proposal.call?.argumentsJson));
  const expiresAt = new Date(
    state.external && plan.budget ? Math.min(limit, Number(plan.budget.deadlineMs)) : limit,
  );
  const updated = await changeTool(
    db,
    stored.id,
    {
      deadline: expiresAt,
      claimedEpoch: state.epoch,
      claimId: request.claimId,
      claimDigest,
      status: 'claimed',
      updatedAt: now,
      dispatchedAt: ['device', 'browser'].includes(stored.executor) ? now : null,
      expiresAt,
      version: stored.version + 1,
    },
    row.id,
  );
  await cancelDeadline(turn, { kind: 'action', actionId: stored.id });
  await scheduleDeadlines(turn, [updated]);
  await openToolCard(turn, updated, definition);
  return response(updated, false, deviceArgumentsJson);
}

export function assertPending(action: StoredAction, input: LoopActionDecision) {
  if (
    action.status !== 'pending' ||
    action.version !== input.version ||
    action.deadline <= new Date()
  )
    fenced();
}

export async function validateDecision(
  turn: LockedTurn,
  action: StoredAction,
  input: LoopActionDecision,
  files?: FileVersionBatch,
) {
  const { db } = turn;
  if (action.executor === 'device' && input.decision === 'approve') {
    const { plan, sources } = await readCurrentPlanBundle(turn);
    const proposal = decode(ProposalSchema, action.proposal);
    const wire = deviceArguments(turn, plan, sources?.deviceDirectory, proposal);
    const definition = plan.tools.find((item) => item.name === proposal.call?.name);
    if (!definition) revoked();
    const writes = isDeviceFileWrite(definition);
    if (writes && input.resourceVersion !== requireResourceVersion(action.resourceVersion))
      fenced();
    if (proposal.deviceOwnerId) {
      await assertWorkspaceDeviceGrant(db, turn.row, definition, proposal);
    }
    // Corrected arguments can name another file. Bind the approval to that one.
    if (writes && files) {
      if (!wire) revoked();
      return files.prepare(turn, definition, proposal, wire, action.registrationDigest);
    }
  }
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
// The authenticated dispatch determines the canonical comparison.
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

type StagedReceipt = { encoded: string; evidence?: BuiltinEvidence; hasApp: boolean };
const receiptKey = (id: string) => 'receipt-' + sha256(id);

function receiptDigest(stored: StoredAction, receipt: Receipt) {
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
  return sha256(JSON.stringify([dispatchId, stored.id, status, canonical]));
}

// TS tools return their result to the worker. Keep private host evidence and
// a short-lived copy for a lost stream. Only Go can make the command visible
// to a model, and RecordReceipt has to succeed before the model continues.
export async function stageAdapterReceipt(
  turn: LockedTurn,
  stored: StoredAction,
  receipt: Receipt,
  app?: McpAppResult,
  evidence?: BuiltinEvidence,
) {
  const { db, row, state } = turn;
  if (
    stored.ownerTurn !== row.id ||
    !stored.dispatchedAt ||
    !stored.claimedEpoch ||
    ['device', 'browser'].includes(stored.executor)
  )
    fenced();
  const digest = receiptDigest(stored, receipt);
  if (stored.receipt) {
    if (stored.digest !== digest) reused();
    return;
  }
  if (state.stopRequested || stored.status === 'unknown') {
    await record(turn, stored, receipt);
    return;
  }
  if (stored.status !== 'claimed' || state.phase === 'committed') fenced();
  const key = receiptKey(stored.dispatchId);
  const store = records(db, row.id);
  const prior = await store.get<StagedReceipt>('receipt', key);
  if (prior) {
    if (receiptDigest(stored, decode(ReceiptSchema, prior.data.encoded)) !== digest) reused();
    return;
  }
  if (app && receipt.status === 'completed') await retainApp(turn, stored, app);
  await schedule(
    db,
    'recovery',
    { eventId: key, turnId: row.id, actionId: stored.id, kind: 'receipt' },
    Date.now() + 10000,
  );
  await store.write('receipt', key, {
    encoded: encode(ReceiptSchema, receipt),
    evidence,
    hasApp: !!app,
  } satisfies StagedReceipt);
}

async function clearStage(turn: LockedTurn, key: string, version: bigint) {
  const { db, row } = turn;
  await records(db, row.id).remove('receipt', key, version);
  await acknowledge(db, { id: key, turnId: row.id, queue: 'recovery', lease: '' });
}

export async function drainAdapterReceipts(db: LobeChatDatabase, config: LoopDeployment) {
  const batch = await claimWork(db, 'recovery', 32, 120000);
  for (const event of batch) {
    try {
      await withLockedTurn(db, config, event.turnId, async (turn) => {
        const stored = await records(turn.db, event.turnId).get<StagedReceipt>('receipt', event.id);
        if (!stored) return;
        const action = await lockAction(turn, event.actionId!);
        if (receiptKey(action.dispatchId) !== event.id) fenced();
        const receipt = decode(ReceiptSchema, stored.data.encoded);
        if (
          action.receipt ||
          turn.state.stopRequested ||
          turn.state.phase === 'committed' ||
          action.status === 'unknown'
        ) {
          await record(
            turn,
            action,
            receipt,
            undefined,
            undefined,
            stored.data.evidence,
            stored.data.hasApp,
          );
          await records(turn.db, event.turnId).remove('receipt', event.id, stored.version);
          return;
        }
        // The original stream may have completed just before the repair.
        // Never re-invoke the adapter or mint a second claim.
        await submitReceipt(turn, action, receipt, receiptDigest(action, receipt));
      });
      await acknowledge(db, event);
    } catch {
      await retry(db, event);
      console.warn('[AgentLoop] Tool receipt recovery deferred', { turnId: event.turnId });
    }
  }
  return batch.length === 32;
}

async function submitReceipt(
  turn: LockedTurn,
  stored: StoredAction,
  receipt: Receipt,
  digest: string,
) {
  const action = asAction(
    { ...stored, status: receipt.status as StoredAction['status'], version: stored.version + 1 },
    encode(ReceiptSchema, receipt),
  );
  const result = await appendCommand(
    turn,
    create(CommandSchema, {
      action,
      commandId: receiptKey(receipt.dispatchId),
      kind: 'receipt',
    }),
    digest,
  );
  return result.result.acceptedSeq;
}

export async function record(
  turn: LockedTurn,
  stored: StoredAction,
  receipt: Receipt,
  app?: McpAppResult,
  cursor?: number,
  evidence?: BuiltinEvidence,
  stagedApp = false,
  result?: KeptResult,
) {
  const { db, row, state } = turn;
  const { dispatchId, receiptId, status, resultJson } = receipt;
  const digest = receiptDigest(stored, receipt);
  if (stored.ownerTurn !== row.id) fenced();
  if (state.external) await validateExternalReceipt(turn, dispatchId, status, resultJson);
  if (stored.receipt) {
    if (stored.digest !== digest) reused();
    await finishToolCard(turn, stored, decode(ReceiptSchema, stored.receipt), !!app || stagedApp);
    if (
      stored.todo &&
      stored.status === 'completed' &&
      turn.state.todoReceiptKey !== stored.key &&
      !turn.state.stopRequested &&
      state.phase !== 'committed'
    )
      await writeState(turn, { ...turn.state, todoReceiptKey: stored.key });
    await cancelDeadline(turn, { kind: 'action', actionId: stored.id });
    return {
      eventId: undefined as undefined | string,
      response: create(RecordReceiptResponseSchema, {
        acceptedSeq: BigInt(stored.acceptedSeq ?? state.acceptedSeq),
        content: keptContent(stored, receipt),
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
  const kept = withResult(receipt, result);
  // The Redis cursor is authoritative even if an unrelated command raced
  // the callback. Project only after the durable command has been accepted.
  const acceptedSeq =
    cursor ??
    (evidenceOnly || state.phase === 'committed'
      ? state.acceptedSeq
      : await submitReceipt(turn, stored, receipt, digest));
  const updated = await completeTool(
    db,
    row,
    {
      ...(stored.executor === 'adapter' && status === 'completed' && !evidenceOnly && evidence),
      acceptedSeq,
      actionId: stored.id,
      digest,
      dispatchId,
      receiptId,
      receipt: encode(ReceiptSchema, kept),
    },
    { status: status as StoredAction['status'], version: stored.version + 1 },
  );
  await finishToolCard(turn, updated, kept, !!app || stagedApp);
  if (!evidenceOnly && evidence?.todo && status === 'completed')
    await writeState(turn, { ...turn.state, todoReceiptKey: stored.key });
  await cancelDeadline(turn, { kind: 'action', actionId: stored.id });
  return {
    eventId: undefined as string | undefined,
    response: create(RecordReceiptResponseSchema, {
      acceptedSeq: BigInt(acceptedSeq),
      content: result?.content,
      ownerTurn: row.id,
      version: BigInt(updated.version),
    }),
  };
}

export async function receive(
  db: LobeChatDatabase,
  config: LoopDeployment,
  input: RecordReceiptRequest,
) {
  const { receipt, turnId, actionId } = input;
  if (!receipt) invalid();
  const kept = await prepareReceipt(db, config, { actionId, turnId }, receipt);
  const result = await controlledTurn(
    db,
    config,
    turnId,
    receiptChange(actionId, receipt),
    async (turn) => {
      const stored = await lockAction(turn, actionId);
      if (stored.ownerTurn !== turn.row.id || !stored.claimedEpoch || !stored.dispatchedAt)
        fenced();
      assertEpoch(turn.state, input.epoch);
      if (input.grant) {
        if (input.epoch !== BigInt(stored.claimedEpoch)) fenced();
        verifyGrant(config, stored, input.grant);
      }
      // A replacement worker only inherits evidence from its own inbox. A
      // matching command ID alone never authorizes a different result.
      const key = receiptKey(stored.dispatchId);
      const cursor = await connection(turn.db).dispatch.inspect({ turnId, commandId: key });
      const [command] = cursor.commands;
      const action = command?.action;
      if (
        !cursor.duplicate ||
        command?.kind !== 'receipt' ||
        action?.proposal?.dispatchId !== stored.dispatchId ||
        action.proposal.actionId !== stored.id ||
        !action.receipt ||
        !command.seq
      )
        fenced();
      const digest = receiptDigest(stored, receipt);
      if (receiptDigest(stored, action.receipt) !== digest) reused();
      const staged = await records(turn.db, turnId).get<StagedReceipt>('receipt', key);
      if (staged && receiptDigest(stored, decode(ReceiptSchema, staged.data.encoded)) !== digest)
        reused();
      const projected = await record(
        turn,
        stored,
        action.receipt,
        undefined,
        Number(command.seq),
        staged?.data.evidence,
        staged?.data.hasApp,
        kept,
      );
      if (staged) await clearStage(turn, key, staged.version);
      return projected;
    },
  );
  return result.response;
}

/** A call that a client has to run is dispatched when the turn only waits for
 * it. Its time starts then. Waiting again does not extend it. */
export async function limitClientCalls(turn: LockedTurn, waiting: StoredAction[]) {
  const calls = waiting.filter((t) => t.executor === 'browser' && t.status === 'approved');
  if (!calls.length || turn.state.external) return;
  const { plan } = await readPlanBundle(turn);
  for (const stored of calls) {
    const { call } = decode(ProposalSchema, stored.proposal);
    const tool = plan.tools.find((item) => item.name === call?.name);
    const follows = !!call?.dependsOn.length || tool?.ordered || tool?.serializeBy;
    // It can still have to wait for another call of its group.
    if (follows && waiting.some((t) => t.status !== 'approved' || t.executor !== 'browser'))
      continue;
    const deadline = new Date(Date.now() + executionTime(tool, call?.argumentsJson));
    if (stored.deadline <= deadline) continue;
    const updated = await changeTool(turn.db, stored.id, { deadline }, turn.row.id);
    await cancelDeadline(turn, { kind: 'action', actionId: stored.id });
    await scheduleDeadlines(turn, [updated]);
  }
}

/** What a call that ends without a result reports instead of a notice. */
async function endedCall(
  turn: LockedTurn,
  action: StoredAction,
  { mode, notice }: { mode?: ExpiryMode; notice?: string },
) {
  if (action.executor === 'child') {
    const content = await timedOutChild(turn, action);
    return content ? { content } : undefined;
  }
  if (action.executor !== 'device' || turn.state.external) return;
  const { call, target } = decode(ProposalSchema, action.proposal);
  if (action.status === 'claimed') {
    if (mode === 'all' || action.deadline > new Date()) return;
    const plan = await readPlan(turn);
    return describeDeviceTimeout(plan.tools.find((item) => item.name === call?.name));
  }
  if (notice !== notices.changed || (await findDevice(turn, target))) return;
  return describeMissingDevice({
    deviceId: target,
    workspaceId: turn.row.workspaceId ?? undefined,
  });
}

/** End calls that can no longer produce a result. Redis changes before the
 * database, so a retry closes the cards and reviews that an interrupted
 * attempt left open. Every step here can be repeated. */
export async function expireAction(
  turn: LockedTurn,
  ids: string[],
  options: { mode?: ExpiryMode; notice?: string } = {},
) {
  const { db, row, state } = turn;
  const closed = await expireTools(db, row.id, ids, {
    ...options,
    outcome: (action) => endedCall(turn, action, options),
  });
  for (const action of closed) {
    if (action.executor === 'child' && action.dispatchedAt)
      await enqueueChild(turn, action.id, true);
    await closeToolCard(turn, action);
    await cancelDeadline(turn, { kind: 'action', actionId: action.id });
  }
  if (state.phase === 'committed') {
    if (!closed.length) return closed;
    const pendingCount = (await listTurnTools(db, row.id)).filter(unresolved).length;
    if (pendingCount !== state.pendingCount) await writeState(turn, { ...state, pendingCount });
    return closed;
  }
  for (const action of closed) {
    const command = create(CommandSchema, {
      action: asAction(action),
      commandId: 'expire:' + action.id,
      kind: 'expire',
    });
    await appendCommand(turn, command, sha256(command.commandId));
  }
  return closed;
}
