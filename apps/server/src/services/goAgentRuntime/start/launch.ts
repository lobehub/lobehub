import { toBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import type { AgentState } from '@lobechat/agent-runtime';
import { SourceCheck_By } from '@lobechat/proto/agent-runtime/input';
import { type StartRequest, StartRequestSchema } from '@lobechat/proto/agent-runtime/turn';
import type { RunEngineNote, SerializedAgentHook } from '@lobechat/types';
import { eq } from 'drizzle-orm';

import type { SourceCheckBy } from '@/business/server/agent-run/agentRuntimeSourceCheck';
import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  type GoAgentRuntimeDeployment,
  requireGoAgentRuntimeDeployment,
} from '@/server/modules/GoAgentRuntime/configuration';
import type { RunningTurn } from '@/server/services/aiAgent/steerQueue/eligibility';
import { assertRouteDelivery } from '@/server/services/inboundWebhook/assertRouteDelivery';
import { webhookRouteGrantKey } from '@/server/services/inboundWebhook/routeGrant';
import type { ENGINE_REDIS } from '@/server/services/redis/agentRuntimeHost';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';
import { recordTimings, timePart, type WorkTimings } from '@/server/utils/workTimings';

import { goAgentRuntimeAdmissionError, withSwitchHint } from '../admissionError';
import { documentsAgentOf, type HostOperation } from '../host/operation';
import { toolCatalog } from '../toolCatalog';
import { turnClient } from '../turn/client';
import { turnServices } from '../turn/services';
import { endUnstarted, type StartFailure } from '../turn/unstarted';
import { openAsk, restoreSource } from './ask';
import { buildRunState, collectContext, type RunSource } from './collect';
import { noteFollowUpSettings } from './followUpSettings';
import { buildStartRequest, type TurnTrace } from './request';
import { snapshotStore } from './snapshots';
import { mayViewAnswers } from './viewable';

/** `metadata.turn` of an accepted turn. */
export interface AcceptedTurn extends TurnTrace {
  agentShare?: { agentId: string; canUseDevice: boolean; shareId: string; visitorUserId: string };
  /** `sealAsk`. */
  ask: string;
  assistantMessageId: string;
  /** The agent the whole run tree is charged to. */
  billingAgentId: string;
  branchId: string;
  causeId: string;
  commandDigest: string;
  commitId?: string;
  deploymentId: string;
  /** Why this engine has the turn. Only logged. */
  engineNote?: RunEngineNote;
  epoch?: number;
  /**
   * `engine` when the Go engine builds the first model request, instead of this server. Settled when
   * the turn is accepted, so that a repeated Start does the same.
   */
  firstRequestBy?: 'engine';
  /** Settings a message has to agree with to join the turn. */
  followUpSettings?: RunningTurn;
  generation: number;
  historyRev: number;
  /**
   * `agent-runtime` when what this server keeps about the turn is in the Redis of the engine.
   * Absent when it is in `REDIS_URL`. Never changes, and a child has the one of its parent: see
   * `HostStores`.
   */
  hostStore?: typeof ENGINE_REDIS;
  parentDispatchId?: string;
  /**
   * Who judges what the turn may still read, unless this server does it alone. Settled like
   * `firstRequestBy`, for the whole turn.
   */
  sourceCheckBy?: Exclude<SourceCheckBy, 'host'>;
  /** When a child is stopped, as epoch milliseconds. */
  stopAtMs?: number;
  trigger?: string;
}

export const acceptedTurn = ({ metadata }: Pick<HostOperation, 'metadata'>) =>
  metadata?.turn as AcceptedTurn | undefined;

/** The largest Start the engine reads. */
const mostBytes = 128 * 1024 * 1024;

/** How long the process that accepted a turn keeps trying. */
const pausesMs = [500, 1000, 2000, 4000, 8000];
const callTimeoutMs = 15_000;
/**
 * A younger turn may still be on its way. Meeting it does no harm, but the
 * context would be collected twice.
 */
export const restartAfterMs = 2 * 60_000;
/** A turn that cannot be collected this long will not be collected later either. */
export const giveUpAfterMs = 15 * 60_000;

/** The engine will never take this turn. */
class Refused extends Error {
  constructor(readonly failure: StartFailure) {
    super(failure.message);
  }
}

const refusals = new Set([Code.FailedPrecondition, Code.InvalidArgument]);

const readTurn = async (db: LobeChatDatabase, turnId: string) => {
  const [operation] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
  return operation as HostOperation | undefined;
};

const waitsForGo = (operation: HostOperation | undefined): operation is HostOperation =>
  !!operation && operation.status === 'running' && !acceptedTurn(operation)?.epoch;

export const storedHooks = ({ metadata }: HostOperation) =>
  ((metadata?._hooks as SerializedAgentHook[] | undefined) ?? []).map(({ type }) => type);

const checks = {
  compared: SourceCheck_By.HOST_COMPARED,
  engine: SourceCheck_By.ENGINE,
};
const checkNames: Partial<Record<SourceCheck_By, SourceCheckBy>> = {
  [SourceCheck_By.ENGINE]: 'engine',
  [SourceCheck_By.HOST_COMPARED]: 'compared',
};

/** Absent when only this server judges the sources. The engine has no rules for visitors. */
const sourceCheckOf = (operation: HostOperation, { principal }: AgentState) => {
  const by = acceptedTurn(operation)?.sourceCheckBy;
  const agentId = documentsAgentOf(operation);
  return by && agentId && !principal?.actor?.shareVisitor ? { agentId, by: checks[by] } : undefined;
};

type Client = Pick<ReturnType<typeof turnClient>, 'getView' | 'start'>;

async function collect(
  deployment: GoAgentRuntimeDeployment,
  client: Client,
  operation: HostOperation,
  source: RunSource,
  hookTypes: string[],
): Promise<StartRequest> {
  const { deps, params } = source;
  const turn = acceptedTurn(operation)!;
  const timeLimit = operation.metadata?.timeLimit as { deadline: string } | undefined;
  const state = await buildRunState(source);
  const grant = params[webhookRouteGrantKey];
  if (grant)
    try {
      assertRouteDelivery(grant, {
        agentId: state.origin?.agentId,
        shared: !!state.principal?.actor?.shareVisitor,
        toolSet: state.operationToolSet!,
        trigger: state.origin?.trigger,
        userId: deps.userId,
        workspaceId: deps.workspaceId,
      });
    } catch (error) {
      // The owner of the webhook looks for the reason there.
      await new InboundWebhookModel(deps.db, deps.userId, deps.workspaceId).update(
        grant.webhookId,
        { lastError: 'channel_unavailable' },
      );
      throw error;
    }
  const deviceId = state.binding?.device?.id;
  if (deviceId) await noteFollowUpSettings(deps.db, operation.id, { deviceId });
  const byEngine =
    turn.firstRequestBy === 'engine' &&
    (await timePart('viewable', () => mayViewAnswers(deps, state)));
  const { previous, store } = snapshotStore(client, { readsEngine: !byEngine });
  const run = await collectContext(deps, state, store, { assemble: !byEngine });
  return buildStartRequest({
    db: deps.db,
    deployment,
    hookTypes,
    limits: {
      deadlineMs: timeLimit && Date.parse(timeLimit.deadline),
      stopMs: turn.stopAtMs,
    },
    place: turn,
    run,
    snapshots: previous,
    sourceCheck: sourceCheckOf(operation, state),
  });
}

/** The engine never reads a larger request, however often it is sent. */
function measure(request: StartRequest): number {
  const { byteLength } = toBinary(StartRequestSchema, request);
  if (byteLength > mostBytes)
    throw new Refused({
      message: 'The conversation is too large to be sent to the model.',
      outcome: 'too_large',
    });
  return byteLength;
}

/** Resolves once the engine has the turn, now or from an earlier call. */
async function call(client: Client, request: StartRequest) {
  const { needCatalog } = await client.start(request, { timeoutMs: callTimeoutMs });
  if (!needCatalog) return;
  request.toolset!.catalogJson = toolCatalog().json;
  measure(request);
  const again = await client.start(request, { timeoutMs: callTimeoutMs });
  if (again.needCatalog)
    throw new ConnectError('The catalog was not accepted', Code.InvalidArgument);
}

/**
 * Hands the turn over. The engine keeps the first Start of a turn, so the same
 * request can be sent again whenever its answer was lost.
 *
 * @returns whether the engine has it. If not, a later restart finds out.
 */
async function send(
  client: Client,
  request: StartRequest,
  collected: WorkTimings,
  hostStore: AcceptedTurn['hostStore'],
): Promise<boolean> {
  const startedAt = performance.now();
  const byteLength = measure(request);
  const { turnId } = request;
  for (const pause of [...pausesMs, undefined])
    try {
      await call(client, request);
      turnLog.info('A turn was handed over', {
        bytes: byteLength,
        collectMs: collected.ms,
        // Who builds the first model request.
        firstRequestBy: request.context?.fresh ? 'engine' : 'host',
        handOverMs: Math.round(performance.now() - startedAt),
        // Which Redis has what this server keeps about it.
        hostStore: hostStore ?? 'main',
        operationId: turnId,
        parts: collected.parts,
        // Who judges what the turn may still read.
        sourceCheckBy: checkNames[request.context?.sourceCheck?.by ?? 0] ?? 'host',
      });
      return true;
    } catch (cause) {
      if (cause instanceof Refused) throw cause;
      const error = ConnectError.from(cause);
      // Its text may quote what was sent, and belongs in no log.
      const report = { code: Code[error.code], operationId: turnId };
      if (refusals.has(error.code)) {
        turnLog.error('A turn was refused', report);
        throw new Refused({
          message: 'The execution service cannot run this turn.',
          outcome: 'refused',
        });
      }
      if (error.code === Code.AlreadyExists) {
        turnLog.error('A turn belongs to another conversation', report);
        return false;
      }
      if (pause === undefined) {
        turnLog.error('A turn could not be handed over', report);
        return false;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, pause);
      });
    }
  return false;
}

/** What a user is told. The other engine is offered for what only this one cannot do. */
const failureOf = (operation: HostOperation, error: unknown): StartFailure => {
  // A child has the engine of its parent, whose model reads this.
  const offer = operation.parentOperationId ? (message: string) => message : withSwitchHint;
  if (error instanceof Refused) {
    const { message, outcome } = error.failure;
    return outcome === 'refused' ? { ...error.failure, message: offer(message) } : error.failure;
  }
  if (error instanceof ConnectError) {
    const { code, message } = goAgentRuntimeAdmissionError(error);
    return { message: code === 'SERVICE_UNAVAILABLE' ? offer(message) : message };
  }
  return { message: error instanceof Error ? error.message : 'Unknown error starting agent' };
};

async function handOver(
  db: LobeChatDatabase,
  client: Client,
  turnId: string,
  collecting: () => Promise<StartRequest>,
) {
  let collected: WorkTimings = { ms: 0, parts: {} };
  const request = await recordTimings(collecting, (timings, result) => {
    collected = timings;
    // The line of the hand-over has them otherwise.
    if (!result)
      turnLog.info('The context of a turn was not collected', { operationId: turnId, ...timings });
  });
  // Somebody may have stopped it meanwhile. The engine would find out as well.
  const operation = await readTurn(db, turnId);
  if (!waitsForGo(operation)) return;
  await send(client, request, collected, acceptedTurn(operation)?.hostStore);
}

/** Starts a turn right after it was accepted, with all its process knows. */
export async function launch(
  db: LobeChatDatabase,
  deployment: GoAgentRuntimeDeployment,
  operation: HostOperation,
  source: RunSource,
  hookTypes: string[] = storedHooks(operation),
) {
  const client = turnClient(deployment);
  try {
    await handOver(db, client, operation.id, () =>
      collect(deployment, client, operation, source, hookTypes),
    );
  } catch (error) {
    // Nothing was sent, or the engine said no.
    const failure = failureOf(operation, error);
    if (!(error instanceof Refused))
      turnLog.error('A turn could not be prepared', { error, operationId: operation.id });
    await endUnstarted(db, operation.id, turnServices(db, deployment).report, { failure });
  }
}

/**
 * Starts a turn again whose process may have died before the engine had it.
 * Several servers may do so at once: the engine keeps the first Start.
 */
export async function restart(
  db: LobeChatDatabase,
  turnId: string,
  deployment: GoAgentRuntimeDeployment = requireGoAgentRuntimeDeployment(),
) {
  const operation = await readTurn(db, turnId);
  if (!waitsForGo(operation)) return;
  const turn = acceptedTurn(operation);
  const age = Date.now() - operation.createdAt.getTime();
  if (turn?.deploymentId !== deployment.AGENT_RUNTIME_DEPLOYMENT_ID || age < restartAfterMs) return;

  const client = turnClient(deployment);
  const knows = async () => (await client.getView({ turnId, visibility: 'owner' })).found;
  if (await knows()) return;
  const fail = (failure: StartFailure) =>
    endUnstarted(db, turnId, turnServices(db, deployment).report, { failure });
  try {
    await handOver(db, client, turnId, async () =>
      collect(
        deployment,
        client,
        operation,
        await restoreSource(db, operation, await openAsk(deployment, turnId, turn.ask)),
        storedHooks(operation),
      ),
    );
  } catch (error) {
    if (error instanceof Refused) {
      await fail(failureOf(operation, error));
      return;
    }
    turnLog.error('A turn could not be prepared again', { error, operationId: turnId });
    // Another server may have been faster. An error of this question decides nothing.
    if (age >= giveUpAfterMs && !(await knows())) await fail(failureOf(operation, error));
  }
}
