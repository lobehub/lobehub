/**
 * Group Management Server Runtime — server-side group orchestration.
 *
 * The supervisor agent runs as a normal durable QStash operation; its
 * `builtin-group-management` tool calls execute here as deferred tools. Each action
 * forks group member(s) via the injected `ctx.agentMember` runner and returns
 * `deferred: true`: the agent runtime parks the supervisor (`waiting_for_async_tool`),
 * and the group-action member completion bridge backfills + resumes/finishes it
 * once the K=N member barrier passes.
 *
 *   - speak      → one in-group member, resume (or finish on skipCallSupervisor)
 *   - broadcast  → N in-group members (tools disabled), resume/finish
 *   - delegate   → one in-group member, finish (supervisor hands off)
 *   - executeAgentTask(s) → isolated thread member(s), resume/finish
 *   - runFlowStep → the members of one flow step, isolated, resume (see GroupFlowService)
 *
 * Mirrors the client GroupOrchestrationRuntime semantics, but the supervisor's
 * own operation IS the orchestration loop — no separate driver.
 */
import type {
  BroadcastParams,
  CreateWorkflowParams,
  DelegateParams,
  ExecuteTaskParams,
  ExecuteTasksParams,
  InterruptParams,
  RunFlowStepParams,
  SpeakParams,
  SummarizeParams,
  UpdateFlowParams,
  VoteParams,
} from '@lobechat/builtin-tool-group-management';
import { GroupManagementIdentifier } from '@lobechat/builtin-tool-group-management';
import type { BuiltinServerRuntimeOutput } from '@lobechat/types';

import { GroupFlowService } from '../../groupFlow';
import type { ToolExecutionContext } from '../types';
import type { ServerRuntimeRegistration } from './types';

const buildError = (content: string, code: string): BuiltinServerRuntimeOutput => ({
  content,
  error: { code, message: content },
  success: false,
});

/**
 * The runner is only injected for a run that can dispatch group members: one
 * with an agent, a topic and a group, a member launcher, and no share visitor
 * (see `buildServerAgentMemberRunner`). Name that condition and the way out so
 * the model stops retrying.
 */
const AGENT_MEMBER_UNAVAILABLE = buildError(
  'Group orchestration is not available in this runtime: it needs a group conversation run ' +
    'that can dispatch group members, and this run cannot. Do not retry this tool. ' +
    'Continue the task yourself, or delegate with another available agent tool.',
  'AGENT_MEMBER_UNAVAILABLE',
);

/**
 * Inline start-failure error. When the runner reports per-member reasons
 * (e.g. "The model provider returned an empty completion."), surface them so
 * the supervisor can diagnose and adapt instead of retrying blind — mirrors
 * `ServerSubAgentRunResult.error` for callSubAgent (issue #16257).
 */
const startFailed = (errors?: string[]): BuiltinServerRuntimeOutput =>
  errors && errors.length > 0
    ? buildError(
        `Agent member(s) failed to start.\n${errors.map((e) => `- ${e}`).join('\n')}`,
        'AGENT_MEMBER_START_FAILED',
      )
    : buildError('Agent member(s) failed to start.', 'AGENT_MEMBER_START_FAILED');

class GroupManagementExecutionRuntime {
  // ==================== Communication Coordination ====================

  /** Let a single member speak in the shared group session (non-isolated). */
  speak = async (
    params: SpeakParams,
    ctx: ToolExecutionContext,
  ): Promise<BuiltinServerRuntimeOutput> => {
    if (!ctx.agentMember) return AGENT_MEMBER_UNAVAILABLE;
    if (!params.agentId) return buildError('agentId is required.', 'INVALID_ARGUMENTS');

    const { errors, started } = await ctx.agentMember.run({
      members: [{ agentId: params.agentId, instruction: params.instruction }],
      mode: 'in_group',
      onComplete: params.skipCallSupervisor ? 'finish' : 'resume',
    });
    if (!started) return startFailed(errors);

    return {
      content: '',
      deferred: true,
      state: { agentId: params.agentId, status: 'pending', type: 'speak' },
      success: true,
    };
  };

  /** Let multiple members respond in parallel (tools disabled — opinions only). */
  broadcast = async (
    params: BroadcastParams,
    ctx: ToolExecutionContext,
  ): Promise<BuiltinServerRuntimeOutput> => {
    if (!ctx.agentMember) return AGENT_MEMBER_UNAVAILABLE;
    const agentIds = params.agentIds ?? [];
    if (agentIds.length === 0) return buildError('agentIds is required.', 'INVALID_ARGUMENTS');

    const { errors, started } = await ctx.agentMember.run({
      disableTools: true,
      members: agentIds.map((agentId) => ({ agentId, instruction: params.instruction })),
      mode: 'in_group',
      onComplete: params.skipCallSupervisor ? 'finish' : 'resume',
    });
    if (!started) return startFailed(errors);

    return {
      content: '',
      deferred: true,
      state: { agentIds, status: 'pending', type: 'broadcast' },
      success: true,
    };
  };

  /** Delegate the conversation to a member; the supervisor exits afterwards. */
  delegate = async (
    params: DelegateParams,
    ctx: ToolExecutionContext,
  ): Promise<BuiltinServerRuntimeOutput> => {
    if (!ctx.agentMember) return AGENT_MEMBER_UNAVAILABLE;
    if (!params.agentId) return buildError('agentId is required.', 'INVALID_ARGUMENTS');

    const { errors, started } = await ctx.agentMember.run({
      members: [{ agentId: params.agentId, instruction: params.reason }],
      mode: 'in_group',
      // Delegate hands control to the member — finish without another supervisor turn.
      onComplete: 'finish',
    });
    if (!started) return startFailed(errors);

    return {
      content: '',
      deferred: true,
      state: { agentId: params.agentId, status: 'pending', type: 'delegate' },
      success: true,
    };
  };

  // ==================== Task Execution (isolated threads) ====================

  /**
   * Run a member as an isolated-thread task. `runInClient` only takes effect on
   * the desktop client (handled by the client orchestrator); on the cloud/web
   * server there is no local FS/shell, so the task always runs server-side.
   */
  executeAgentTask = async (
    params: ExecuteTaskParams,
    ctx: ToolExecutionContext,
  ): Promise<BuiltinServerRuntimeOutput> => {
    if (!ctx.agentMember) return AGENT_MEMBER_UNAVAILABLE;
    if (!params.agentId || !params.instruction) {
      return buildError('agentId and instruction are required.', 'INVALID_ARGUMENTS');
    }

    const { errors, started } = await ctx.agentMember.run({
      members: [{ agentId: params.agentId, instruction: params.instruction }],
      mode: 'isolated',
      onComplete: params.skipCallSupervisor ? 'finish' : 'resume',
      timeout: params.timeout,
    });
    if (!started) return startFailed(errors);

    return {
      content: '',
      deferred: true,
      state: { agentId: params.agentId, status: 'pending', type: 'executeAgentTask' },
      success: true,
    };
  };

  /** Run multiple members as parallel isolated-thread tasks. */
  executeAgentTasks = async (
    params: ExecuteTasksParams,
    ctx: ToolExecutionContext,
  ): Promise<BuiltinServerRuntimeOutput> => {
    if (!ctx.agentMember) return AGENT_MEMBER_UNAVAILABLE;
    const tasks = params.tasks ?? [];
    if (tasks.length === 0) return buildError('tasks is required.', 'INVALID_ARGUMENTS');

    const { errors, started } = await ctx.agentMember.run({
      members: tasks.map((task) => ({ agentId: task.agentId, instruction: task.instruction })),
      mode: 'isolated',
      onComplete: params.skipCallSupervisor ? 'finish' : 'resume',
      // Per-task timeouts collapse to the longest; the barrier waits for all.
      timeout: tasks.reduce((max, task) => Math.max(max, task.timeout ?? 0), 0) || undefined,
    });
    if (!started) return startFailed(errors);

    return {
      content: '',
      deferred: true,
      state: { status: 'pending', tasks: tasks.map((t) => t.agentId), type: 'executeAgentTasks' },
      success: true,
    };
  };

  // ==================== Flow ====================

  runFlowStep = async (
    params: RunFlowStepParams,
    ctx: ToolExecutionContext,
  ): Promise<BuiltinServerRuntimeOutput> => {
    const service = GroupFlowService.fromToolContext(ctx);
    if (!service) return AGENT_MEMBER_UNAVAILABLE;
    return service.runStep(params, ctx);
  };

  updateFlow = async (
    params: UpdateFlowParams,
    ctx: ToolExecutionContext,
  ): Promise<BuiltinServerRuntimeOutput> => {
    const service = GroupFlowService.fromToolContext(ctx);
    if (!service)
      return buildError(
        'The flow can only be changed from a conversation in the group.',
        'NO_GROUP_CONTEXT',
      );
    return service.updateFlow(params);
  };

  // ==================== Not yet implemented on the server ====================
  // Mirror the client stubs. These actions have no server orchestration yet —
  // they must surface explicit `success: false` errors (not success-shaped
  // text) so the supervisor LLM can adapt instead of treating the stub output
  // as a completed action.

  interrupt = async (params: InterruptParams): Promise<BuiltinServerRuntimeOutput> => ({
    content: `Interrupt is not yet supported in server orchestration (task ${params.taskId}).`,
    success: true,
  });

  summarize = async (_params: SummarizeParams): Promise<BuiltinServerRuntimeOutput> => ({
    content: 'Summarize is not yet implemented in server orchestration.',
    success: true,
  });

  createWorkflow = async (params: CreateWorkflowParams): Promise<BuiltinServerRuntimeOutput> => ({
    content: `Workflow creation is not yet implemented ("${params.name}").`,
    success: true,
  });

  vote = async (params: VoteParams): Promise<BuiltinServerRuntimeOutput> =>
    buildError(
      "Voting is not yet implemented. Collect members' opinions with `broadcast` instead, " +
        'then tally the responses yourself.',
      'VOTE_NOT_IMPLEMENTED',
    );
}

const runtime = new GroupManagementExecutionRuntime();

export const groupManagementRuntime: ServerRuntimeRegistration = {
  factory: () => runtime,
  identifier: GroupManagementIdentifier,
};
