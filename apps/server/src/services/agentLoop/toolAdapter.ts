import { create } from '@bufbuild/protobuf';
import { isShareToolApiGranted } from '@lobechat/const';

import { AgentModel } from '@/database/models/agent';
import { AgentShareModel } from '@/database/models/agentShare';
import type { LobeChatDatabase } from '@/database/type';
import type { McpAppResult, McpDispatch } from '@/libs/mcp/catalog';
import { McpSuspended } from '@/libs/mcp/continuation';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  type InvokeToolRequest,
  InvokeToolResponseSchema,
  ProposalSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { ToolCallSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { mcpService } from '@/server/services/mcp';
import { ToolExecutionService } from '@/server/services/toolExecution';
import { BuiltinToolsExecutor } from '@/server/services/toolExecution/builtin';

import { resolveEffectiveShareToolGrants } from '../aiAgent/shareGate/grants';
import { makeReceipt, stageAdapterReceipt, verifyGrant } from './actions';
import { lockAction } from './actionState';
import { builtinContext, collectBuiltinEvidence } from './builtinContext';
import { cancelNamedChild } from './childRuns';
import { runCode } from './code/run';
import { enqueueChild } from './delivery';
import { isSkillScript } from './deviceSkill';
import { type BuiltinEvidence } from './execution/toolRequests';
import { changeTool } from './execution/toolRequests';
import { appendCommand } from './inbox';
import { refreshedPlan, refreshPlan } from './sourceRefresh';
import { assertEpoch, decode, encode, fenced, reused, revoked, sha256 } from './state';
import { type Activation, isCatalogTool } from './toolActivation';
import { notices } from './toolNotices';
import { ToolProgress } from './toolProgress';
import { canReadArchive, limitResult } from './toolResult';
import { executeConnector } from './toolSessions/connector';
import { interactionFor } from './toolSessions/interaction';
import { assertStillAuthorized, readTurn, withLockedTurn } from './transaction';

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
    if (
      ['device', 'browser'].includes(stored.executor) ||
      request.definitionVersion !== proposal.definitionVersion ||
      request.target !== proposal.target ||
      stored.dispatchId !== request.dispatchId ||
      !request.call ||
      !proposal.call ||
      encode(ToolCallSchema, request.call) !== encode(ToolCallSchema, proposal.call)
    )
      revoked();
    const bundle = await refreshedPlan(turn);
    const { plan } = bundle;
    const tool = plan.tools.find((item) => item.name === proposal.call?.name);
    await assertStillAuthorized(turn);
    const settle = async (status: 'completed' | 'failed', result: object) => {
      const dispatchedAt = new Date();
      await changeTool(tx, stored.id, { dispatchedAt }, turn.row.id);
      const receipt = makeReceipt(
        stored.id,
        stored.dispatchId,
        'tool:' + stored.dispatchId,
        status,
        JSON.stringify(result),
        dispatchedAt.getTime(),
        Date.now(),
      );
      await stageAdapterReceipt(turn, { ...stored, dispatchedAt }, receipt);
      return receipt;
    };
    if (
      !tool ||
      tool.executor !== stored.executor ||
      tool.version !== proposal.definitionVersion ||
      tool.target !== proposal.target
    )
      // The tool changed after the claim. Without an answer the call would stay
      // claimed until its timeout, with nothing for the model to act on.
      return {
        ready: false as const,
        receipt: await settle('failed', {
          content: notices.changed,
          error: { code: 'TOOL_CHANGED', message: notices.changed },
          success: false,
        }),
      };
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
    const context =
      tool.executor === 'adapter' && !isCatalogTool(tool)
        ? await builtinContext(turn, plan, tool, bundle.sources, stored.todoCallStreak)
        : undefined;
    // A stored adapter from a pre-capability plan must never call the old
    // gateway or silently run a device command in a cloud sandbox.
    if (context?.activeDeviceId && isSkillScript(tool.namespace, tool.apiName)) revoked();
    // Activating changes the same durable Plan the next Sync reads.
    // Commit the revision and receipt together so a lost response cannot
    // apply it twice or leave an activation without an audit trail.
    if (isCatalogTool(tool)) {
      const activation: Activation = {
        callId: proposal.call.id,
        apiName: tool.apiName,
        argumentsJson: proposal.call.argumentsJson,
      };
      await refreshPlan(turn, config, activation, bundle);
      if (!activation.result) revoked();
      const result = activation.result;
      const receipt = await settle(result.success ? 'completed' : 'failed', result);
      // The worker does not poll the host at ordinary tool boundaries. Publish
      // the new plan before the receipt can authorize the next model request.
      if (activation.changed) {
        const commandId = 'activation-' + sha256(stored.dispatchId);
        await appendCommand(
          turn,
          create(CommandSchema, { commandId, kind: 'invalidate' }),
          sha256(commandId),
        );
      }
      return { ready: false as const, receipt };
    }
    await changeTool(tx, stored.id, { dispatchedAt: new Date() }, turn.row.id);
    const startChild = tool.executor === 'child' && tool.apiName !== 'cancelSubAgent';
    if (startChild) await enqueueChild(turn, stored.id);
    if (startChild) return { ready: false as const, receipt: undefined };
    return {
      ready: true as const,
      context,
      readable: canReadArchive(plan),
      actionId: stored.id,
      iterationNo: proposal.iterationNo,
      call: proposal.call,
      deadline: stored.expiresAt.getTime(),
      tool,
      run: {
        agentId: row.agentId,
        agentShareVisitor,
        billingAgentId: state.billingAgentId ?? row.agentId,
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
  input: Extract<Awaited<ReturnType<typeof begin>>, { ready: true }>,
  signal: AbortSignal,
  progress: ToolProgress,
  onAppResult: McpDispatch['onAppResult'],
  evidence: (value?: BuiltinEvidence) => void,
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
    return executeConnector(db, run, tool, call.argumentsJson, {
      signal,
      onProgress: progress.report,
      onAppResult,
      interaction: interactionFor(db, config, run.operationId, input.actionId),
    });
  }
  if (!input.context) revoked();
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
      skipResultTruncation: true,
      toolResultMaxLength: policy?.chatConfig?.toolResultMaxLength,
      toolCallId: call.id,
      ...input.context,
    },
  );
  evidence(collectBuiltinEvidence(tool, call.id, input.iterationNo, result));
  return {
    success: result.success,
    content: result.content,
    error: result.error,
    executionTime: result.executionTime,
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
  // Nothing is left to run here: a child was started, or the call is answered.
  if (!input.ready) {
    yield create(InvokeToolResponseSchema, { accepted: true, dispatchId, seq: 1n });
    yield create(InvokeToolResponseSchema, {
      accepted: true,
      complete: true,
      dispatchId,
      seq: 2n,
      receipt: input.receipt,
    });
    return;
  }
  const started = Date.now();
  const timeout = AbortSignal.timeout(Math.max(1, Math.min(input.deadline - started, 2147483647)));
  const controller = AbortSignal.any([signal, timeout]);
  const progress = new ToolProgress();
  const finished = (async () => {
    let receipt;
    let app: McpAppResult | undefined;
    let evidence: BuiltinEvidence | undefined;
    try {
      if (input.tool.executor === 'code')
        return await runCode(
          { db, deployment: config, turnId: input.run.operationId, actionId },
          input.call.argumentsJson,
          controller,
        );
      const result = await execute(
        db,
        config,
        input,
        controller,
        progress,
        (view) => {
          app = view;
        },
        (value) => {
          evidence = value;
        },
      );
      const finishedAt = Date.now();
      receipt = makeReceipt(
        actionId,
        dispatchId,
        'tool:' + dispatchId,
        result.success ? 'completed' : 'failed',
        JSON.stringify(await limitResult(db, input.run, input, result)),
        started,
        finishedAt,
      );
    } catch (error) {
      if (error instanceof McpSuspended) return;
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
    await withLockedTurn(db, config, request.turnId, async (turn) => {
      const stored = await lockAction(turn, actionId);
      verifyGrant(config, stored, request.grant);
      await stageAdapterReceipt(turn, stored, receipt, app, evidence);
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
  // Go accepts the command before asking the host to write business rows.
  const completed = await finished;
  yield create(InvokeToolResponseSchema, {
    accepted: true,
    complete: true,
    dispatchId,
    receipt: completed,
    seq: ++seq,
  });
}
