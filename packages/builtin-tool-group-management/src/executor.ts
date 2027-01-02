/**
 * Lobe Group Management Executor
 *
 * Handles all group management tool calls for multi-agent orchestration.
 * Note: Member management (searchAgent, inviteAgent, createAgent, removeAgent)
 * is handled by group-agent-builder. This executor focuses on orchestration.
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
import {
  GroupManagementApiName,
  GroupManagementIdentifier,
} from '@lobechat/builtin-tool-group-management';
import type { BuiltinToolContext, BuiltinToolResult, ToolAfterCallContext } from '@lobechat/types';
import { BaseExecutor } from '@lobechat/types';

import { getChatGroupStoreState } from '@/store/agentGroup';

class GroupManagementExecutor extends BaseExecutor<typeof GroupManagementApiName> {
  readonly identifier = GroupManagementIdentifier;
  protected readonly apiEnum = GroupManagementApiName;

  /** `updateFlow` runs on the server; the panel beside the conversation shows it right away. */
  onAfterCall = async ({ apiName, result }: ToolAfterCallContext): Promise<void> => {
    if (apiName !== GroupManagementApiName.updateFlow || !result.success) return;
    const store = getChatGroupStoreState();
    if (store.activeGroupId) await store.refreshGroupDetail(store.activeGroupId);
  };

  // ==================== Communication Coordination ====================

  speak = async (params: SpeakParams, ctx: BuiltinToolContext): Promise<BuiltinToolResult> => {
    // Register afterCompletion callback to trigger orchestration after AgentRuntime completes
    // This avoids race conditions with message updates
    if (ctx.groupOrchestration && ctx.agentId && ctx.registerAfterCompletion) {
      ctx.registerAfterCompletion(() =>
        ctx.groupOrchestration!.triggerSpeak({
          agentId: params.agentId,
          instruction: params.instruction,
          skipCallSupervisor: params.skipCallSupervisor,
          supervisorAgentId: ctx.agentId!,
        }),
      );
    }

    // Returns stop: true to indicate the supervisor should stop and let agent respond
    return {
      content: `Triggered agent "${params.agentId}" to respond.`,
      state: {
        agentId: params.agentId,
        instruction: params.instruction,
        skipCallSupervisor: params.skipCallSupervisor,
        type: 'speak',
      },
      stop: true,
      success: true,
    };
  };

  broadcast = async (
    params: BroadcastParams,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    // Register afterCompletion callback to trigger orchestration after AgentRuntime completes
    // This avoids race conditions with message updates
    if (ctx.groupOrchestration && ctx.agentId && ctx.registerAfterCompletion) {
      ctx.registerAfterCompletion(() =>
        ctx.groupOrchestration!.triggerBroadcast({
          agentIds: params.agentIds,
          instruction: params.instruction,
          skipCallSupervisor: params.skipCallSupervisor,
          supervisorAgentId: ctx.agentId!,
          toolMessageId: ctx.messageId, // Pass tool message ID for correct parent-child relationship
        }),
      );
    }

    // Returns stop: true to trigger multiple agents to respond in parallel
    // metadata.agentCouncil marks this tool message for parallel display in conversation-flow
    return {
      content: `Triggered broadcast to agents: ${params.agentIds.join(', ')}.`,
      metadata: { agentCouncil: true },
      state: {
        agentIds: params.agentIds,
        instruction: params.instruction,
        skipCallSupervisor: params.skipCallSupervisor,
        type: 'broadcast',
      },
      stop: true,
      success: true,
    };
  };

  delegate = async (
    params: DelegateParams,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    // Register afterCompletion callback to trigger orchestration after AgentRuntime completes
    // This avoids race conditions with message updates
    if (ctx.groupOrchestration && ctx.agentId && ctx.registerAfterCompletion) {
      ctx.registerAfterCompletion(() =>
        ctx.groupOrchestration!.triggerDelegate({
          agentId: params.agentId,
          reason: params.reason,
          supervisorAgentId: ctx.agentId!,
        }),
      );
    }

    // The supervisor exits and delegated agent takes control
    return {
      content: `Delegated conversation control to agent "${params.agentId}".`,
      state: {
        agentId: params.agentId,
        reason: params.reason,
        type: 'delegate',
      },
      stop: true,
      success: true,
    };
  };

  // ==================== Task Execution ====================

  executeAgentTask = async (
    params: ExecuteTaskParams,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    const { agentId, instruction, timeout, skipCallSupervisor, runInClient } = params;

    // Register afterCompletion callback to trigger async task execution after AgentRuntime completes
    // This follows the same pattern as speak/broadcast - trigger mode, not blocking
    if (ctx.groupOrchestration && ctx.agentId && ctx.registerAfterCompletion) {
      ctx.registerAfterCompletion(() =>
        ctx.groupOrchestration!.triggerExecuteTask({
          agentId,
          instruction,
          runInClient,
          skipCallSupervisor,
          supervisorAgentId: ctx.agentId!,
          timeout,
          toolMessageId: ctx.messageId,
        }),
      );
    }

    // Returns stop: true to indicate the supervisor should stop and let the task execute
    return {
      content: `Triggered async task for agent "${agentId}"${runInClient ? ' (client-side)' : ''}.`,
      state: {
        agentId,
        instruction,
        runInClient,
        skipCallSupervisor,
        timeout,
        type: 'executeAgentTask',
      },
      stop: true,
      success: true,
    };
  };

  executeAgentTasks = async (
    params: ExecuteTasksParams,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    // Register afterCompletion callback to trigger parallel task execution after AgentRuntime completes
    // This follows the same pattern as executeAgentTask - trigger mode, not blocking
    if (ctx.groupOrchestration && ctx.agentId && ctx.registerAfterCompletion) {
      ctx.registerAfterCompletion(() =>
        ctx.groupOrchestration!.triggerExecuteTasks({
          skipCallSupervisor: params.skipCallSupervisor,
          supervisorAgentId: ctx.agentId!,
          tasks: params.tasks,
          toolMessageId: ctx.messageId,
        }),
      );
    }

    const agentIds = params.tasks.map((t) => t.agentId).join(', ');

    // Returns stop: true to indicate the supervisor should stop and let the tasks execute
    return {
      content: `Triggered ${params.tasks.length} parallel tasks for agents: ${agentIds}.`,
      state: {
        skipCallSupervisor: params.skipCallSupervisor,
        tasks: params.tasks,
        type: 'executeAgentTasks',
      },
      stop: true,
      success: true,
    };
  };

  interrupt = async (
    params: InterruptParams,
    _ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    const { taskId } = params;

    try {
      const { aiAgentService } = await import('@/services/aiAgent');
      const result = await aiAgentService.interruptTask({
        threadId: taskId,
      });

      if (result.success) {
        return {
          content: `Task ${taskId} has been cancelled successfully`,
          state: { cancelled: true, operationId: result.operationId, taskId },
          success: true,
        };
      }

      return {
        content: `Failed to cancel task ${taskId}`,
        state: { cancelled: false, taskId },
        success: false,
      };
    } catch (error) {
      return {
        content: `Failed to interrupt task: ${error instanceof Error ? error.message : 'Unknown error'}`,
        success: false,
      };
    }
  };

  // ==================== Context Management ====================

  summarize = async (
    params: SummarizeParams,
    _ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    // TODO: Implement conversation summarization
    const focusInfo = params.focus ? ` with focus on "${params.focus}"` : '';
    const preserveInfo = params.preserveRecent
      ? ` (preserving ${params.preserveRecent} recent messages)`
      : '';
    return {
      content: `Summarization not yet implemented${focusInfo}${preserveInfo}`,
      success: true,
    };
  };

  // ==================== Flow Control ====================

  createWorkflow = async (
    params: CreateWorkflowParams,
    _ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    // TODO: Implement workflow creation
    return {
      content: `Workflow creation not yet implemented for "${params.name}" with ${params.steps.length} steps`,
      success: true,
    };
  };

  /**
   * Flow runs live on the server: it keeps the order, the limits and the points
   * where the user decides. A run in the browser has no such keeper.
   */
  runFlowStep = async (
    _params: RunFlowStepParams,
    _ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => ({
    content:
      'The flow can not run here: this conversation runs in the browser, and flow runs need the server. Do not retry. Work through the steps yourself with executeAgentTask(s), or tell the user.',
    success: false,
  });

  updateFlow = async (
    _params: UpdateFlowParams,
    _ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => ({
    content:
      'The flow can not be changed from here: this conversation runs in the browser. Do not retry. The user can edit it in the flow panel next to the conversation.',
    success: false,
  });

  vote = async (_params: VoteParams, _ctx: BuiltinToolContext): Promise<BuiltinToolResult> => {
    // TODO: Implement voting mechanism
    return {
      content:
        "Voting is not yet implemented. Collect members' opinions with `broadcast` instead, " +
        'then tally the responses yourself.',
      success: false,
    };
  };
}

export const groupManagementExecutor = new GroupManagementExecutor();
