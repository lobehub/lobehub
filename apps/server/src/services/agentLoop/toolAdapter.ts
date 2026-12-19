import { create } from '@bufbuild/protobuf';
import { isShareToolApiGranted } from '@lobechat/const';
import { eq } from 'drizzle-orm';

import { AgentModel } from '@/database/models/agent';
import { AgentShareModel } from '@/database/models/agentShare';
import { UserModel } from '@/database/models/user';
import { agentLoopActions } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type InvokeToolRequest,
  InvokeToolResponseSchema,
  ProposalSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { ToolCallSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { HeteroToolBridge } from '@/server/services/heteroToolBridge';
import { mcpService } from '@/server/services/mcp';
import { ToolExecutionService } from '@/server/services/toolExecution';
import { BuiltinToolsExecutor } from '@/server/services/toolExecution/builtin';

import { resolveEffectiveShareToolGrants } from '../aiAgent/shareGate/grants';
import { makeReceipt, receive, verifyGrant } from './actions';
import { lockAction } from './actionState';
import { cancelNamedChild } from './childRuns';
import { enqueueChild } from './delivery';
import { assertEpoch, decode, encode, fenced, reused, revoked } from './state';
import { ToolProgress } from './toolProgress';
import { assertStillAuthorized, readCurrentPlan, readTurn, withLockedTurn } from './transaction';

async function begin(db: LobeChatDatabase, config: LoopDeployment, request: InvokeToolRequest) {
  return withLockedTurn(db, config, request.turnId, async (turn) => {
    const { db: tx, row, state } = turn;
    assertEpoch(state, request.epoch);
    const stored = await lockAction(turn, request.actionId);
    verifyGrant(config, stored, request.grant);
    if (stored.dispatchedAt) reused();
    const proposal = decode(ProposalSchema, stored.proposal);
    if (
      stored.status !== 'claimed' ||
      stored.claimedEpoch !== state.epoch ||
      state.stopRequested ||
      !stored.expiresAt ||
      stored.expiresAt <= new Date() ||
      !row.agentId ||
      !row.topicId
    )
      fenced();
    const plan = await readCurrentPlan(turn);
    const tool = plan.tools.find((item) => item.name === proposal.call?.name);
    if (
      !tool ||
      tool.executor === 'device' ||
      tool.executor === 'browser' ||
      tool.executor !== stored.executor ||
      tool.version !== request.definitionVersion ||
      tool.version !== proposal.definitionVersion ||
      request.target !== tool.target ||
      stored.dispatchId !== request.dispatchId ||
      !request.call ||
      !proposal.call ||
      encode(ToolCallSchema, request.call) !== encode(ToolCallSchema, proposal.call)
    )
      revoked();
    await assertStillAuthorized(turn);
    let agentShareVisitor;
    if (state.agentShare) {
      const { shareId, visitorUserId } = state.agentShare;
      const share = await AgentShareModel.findByShareIdWithAccessCheck(tx, shareId, visitorUserId);
      if (
        share.visibility !== 'link' ||
        share.agentId !== row.agentId ||
        share.ownerId !== row.userId ||
        tool.executor !== 'adapter' ||
        !tool.readOnly ||
        tool.approvalRequired ||
        tool.scopes[1] !== 'builtin' ||
        !isShareToolApiGranted(
          resolveEffectiveShareToolGrants(share.shareConfig),
          tool.namespace,
          tool.apiName,
        )
      )
        revoked();
      agentShareVisitor = {
        ...state.agentShare,
        allowReadMemory: share.shareConfig.allowReadMemory,
        canUseDevice: false,
        knowledgeBaseIds: [],
        toolGrants: share.shareConfig.toolGrants,
        skillGrants: share.shareConfig.skillGrants,
      };
    }
    await tx
      .update(agentLoopActions)
      .set({ dispatchedAt: new Date() })
      .where(eq(agentLoopActions.id, stored.id));
    const startChild = tool.executor === 'child' && tool.apiName !== 'cancelSubAgent';
    if (startChild) await enqueueChild(turn, stored.id);
    return {
      startChild,
      call: proposal.call,
      deadline: stored.expiresAt.getTime(),
      tool,
      run: {
        agentId: row.agentId,
        agentShareVisitor,
        billingAgentId: row.agentId,
        groupId: row.chatGroupId ?? undefined,
        messageId: state.assistantMessageId,
        operationId: row.id,
        threadId: row.threadId ?? undefined,
        topicId: row.topicId,
        userId: row.userId,
        workspaceId: row.workspaceId ?? undefined,
      },
    };
  });
}

async function execute(
  db: LobeChatDatabase,
  config: LoopDeployment,
  input: Awaited<ReturnType<typeof begin>>,
  signal: AbortSignal,
  progress: ToolProgress,
) {
  const { run, tool, call } = input;
  signal.throwIfAborted();
  if (tool.executor === 'child') {
    const id = JSON.parse(call.argumentsJson)?.subAgentId;
    if (typeof id !== 'string' || !id || tool.apiName !== 'cancelSubAgent') revoked();
    const parent = await readTurn(db, config, run.operationId);
    await cancelNamedChild(db, config, parent, id);
    return { success: true, content: 'The child was asked to stop.' };
  }
  if (tool.executor === 'mcp' || tool.executor === 'plugin') {
    // Re-resolve scoped connector credentials in the host. Neither the Plan
    // nor the worker receives a private MCP endpoint, access token or headers.
    const settings = await new UserModel(db, run.userId).getUserSettings();
    const market = settings?.market;
    const marketAccessToken =
      market &&
      typeof market === 'object' &&
      'accessToken' in market &&
      typeof market.accessToken === 'string'
        ? market.accessToken
        : undefined;
    const bridge = new HeteroToolBridge(db, run, { marketAccessToken });
    return bridge.exec({
      dispatch: { signal, onProgress: progress.report },
      identifier: tool.namespace,
      api: tool.apiName,
      arguments: JSON.parse(call.argumentsJson),
    });
  }
  const model = new AgentModel(db, run.userId, run.workspaceId);
  const policy = await model.getAgentToolPolicy(run.agentId);
  const service = new ToolExecutionService({
    builtinToolsExecutor: new BuiltinToolsExecutor(db, run.userId),
    mcpService,
  });
  const result = await service.executeTool(
    {
      apiName: tool.apiName,
      arguments: call.argumentsJson,
      id: call.id,
      identifier: tool.namespace,
      source: 'builtin',
      type: 'builtin',
    },
    {
      ...run,
      abortSignal: signal,
      agentVisibility: await model.getAgentVisibility(run.agentId),
      assistantMessageId: run.messageId,
      memoryToolPermission: policy?.chatConfig?.memory?.toolPermission,
      serverDB: db,
      toolManifestMap: {},
    },
  );
  return {
    success: result.success,
    content: result.content,
    state: result.state,
    stop: result.stop,
  };
}

export async function* invokeTool(
  db: LobeChatDatabase,
  config: LoopDeployment,
  request: InvokeToolRequest,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const input = await begin(db, config, request);
  const { actionId, dispatchId } = request;
  if (input.startChild) {
    yield create(InvokeToolResponseSchema, { accepted: true, dispatchId, seq: 1n });
    yield create(InvokeToolResponseSchema, { accepted: true, complete: true, dispatchId, seq: 2n });
    return;
  }
  const started = Date.now();
  const timeout = AbortSignal.timeout(Math.max(1, Math.min(input.deadline - started, 2147483647)));
  const controller = AbortSignal.any([signal, timeout]);
  const progress = new ToolProgress();
  const finished = (async () => {
    let receipt;
    try {
      const result = await execute(db, config, input, controller, progress);
      receipt = makeReceipt(
        actionId,
        dispatchId,
        'tool:' + dispatchId,
        result.success ? 'completed' : 'failed',
        JSON.stringify(result),
        started,
        Date.now(),
      );
    } catch {
      receipt = makeReceipt(
        actionId,
        dispatchId,
        'tool:' + dispatchId,
        'unknown',
        JSON.stringify({ success: false, content: 'Tool result unavailable.' }),
        started,
        Date.now(),
      );
    }
    await receive(db, config, {
      ...request,
      $typeName: 'lobehub.loop.v1.RecordReceiptRequest',
      receipt,
    });
    return receipt;
  })();
  // Persist even if the caller disconnects while a side effect is in flight.
  void finished.then(
    () => progress.close(),
    () => progress.close(),
  );
  let seq = 1n;
  yield create(InvokeToolResponseSchema, { accepted: true, dispatchId, seq: 1n });
  for await (const update of progress.read())
    yield create(InvokeToolResponseSchema, {
      accepted: true,
      dispatchId,
      seq: ++seq,
      progress: update,
    });
  yield create(InvokeToolResponseSchema, {
    accepted: true,
    complete: true,
    dispatchId,
    receipt: await finished,
    seq: ++seq,
  });
}
