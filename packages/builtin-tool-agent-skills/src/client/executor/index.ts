import {
  BaseExecutor,
  type BuiltinServerRuntimeOutput,
  type BuiltinToolContext,
  type BuiltinToolResult,
} from '@lobechat/types';

import type { AgentSkillsExecutionRuntime } from '../../ExecutionRuntime';
import {
  AgentSkillsApiName,
  AgentSkillsIdentifier,
  type CreateSkillArgs,
  type GetSkillArgs,
  type ListSkillsArgs,
  type UpdateSkillArgs,
} from '../../types';

/**
 * Browser executor for runs the browser drives itself (no agent gateway). The
 * gateway runs the same {@link AgentSkillsExecutionRuntime} on the server; this
 * one only maps the tool context and funnels the result.
 */
export class AgentSkillsExecutor extends BaseExecutor<typeof AgentSkillsApiName> {
  readonly identifier = AgentSkillsIdentifier;
  protected readonly apiEnum = AgentSkillsApiName;

  constructor(private runtime: AgentSkillsExecutionRuntime) {
    super();
  }

  private context = (ctx: BuiltinToolContext) => ({
    agentId: ctx.agentId,
    operationId: ctx.operationId,
  });

  private toResult(output: BuiltinServerRuntimeOutput): BuiltinToolResult {
    const errorMessage =
      typeof output.error?.message === 'string' ? output.error.message : undefined;
    const content = output.content || errorMessage || 'Tool execution failed';

    if (!output.success)
      return {
        content,
        error: {
          body: output.error,
          message: errorMessage ?? content,
          type: typeof output.error?.type === 'string' ? output.error.type : 'PluginServerError',
        },
        state: output.state,
        success: false,
      };

    return { content, state: output.state, success: true };
  }

  listSkills = async (params: ListSkillsArgs, ctx: BuiltinToolContext) =>
    this.toResult(await this.runtime.listSkills(params, this.context(ctx)));

  getSkill = async (params: GetSkillArgs, ctx: BuiltinToolContext) =>
    this.toResult(await this.runtime.getSkill(params, this.context(ctx)));

  createSkill = async (params: CreateSkillArgs, ctx: BuiltinToolContext) =>
    this.toResult(await this.runtime.createSkill(params, this.context(ctx)));

  updateSkill = async (params: UpdateSkillArgs, ctx: BuiltinToolContext) =>
    this.toResult(await this.runtime.updateSkill(params, this.context(ctx)));
}
