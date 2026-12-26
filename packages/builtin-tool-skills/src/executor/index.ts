import {
  BaseExecutor,
  type BuiltinServerRuntimeOutput,
  type BuiltinToolContext,
  type BuiltinToolResult,
  type ToolAfterCallContext,
} from '@lobechat/types';

import type { SkillsExecutionRuntime } from '../ExecutionRuntime';
import {
  type ActivateSkillParams,
  type AgentSkillWriteState,
  type CreateSkillArgs,
  type ExecScriptParams,
  type ExportFileParams,
  type GetCommandOutputParams,
  type GetSkillArgs,
  type ListSkillsArgs,
  type ReadReferenceParams,
  type RunCommandParams,
  SKILL_AUTHORING_WRITE_API_NAMES,
  SkillsApiName,
  SkillsIdentifier,
  type UpdateSkillArgs,
} from '../types';

export interface SkillsExecutorOptions {
  /** An agent's own skill was created or updated, in this client or on the server. */
  onSkillWritten?: (params: { agentId: string; skillId?: string }) => Promise<void>;
}

class SkillsExecutor extends BaseExecutor<typeof SkillsApiName> {
  readonly identifier = SkillsIdentifier;
  protected readonly apiEnum = SkillsApiName;

  private getRuntime: (ctx: BuiltinToolContext) => SkillsExecutionRuntime;

  constructor(
    runtime: SkillsExecutionRuntime | ((ctx: BuiltinToolContext) => SkillsExecutionRuntime),
    private options: SkillsExecutorOptions = {},
  ) {
    super();
    this.getRuntime = typeof runtime === 'function' ? runtime : () => runtime;
  }

  execScript = async (
    params: ExecScriptParams,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    try {
      if (ctx.signal?.aborted) {
        return { stop: true, success: false };
      }

      // Pass activatedSkills from stepContext to runtime
      // Server will resolve zipUrls for all activated skills
      const activatedSkills = ctx.stepContext?.activatedSkills;

      const result = await this.getRuntime(ctx).execScript(
        {
          ...params,
          activatedSkills: activatedSkills?.map((s) => ({
            description: s.description,
            id: s.id,
            name: s.name,
          })),
        },
        // The fence is the run owner's decision, resolved into ctx by the
        // caller exactly as for `local-system.runCommand` — never from params.
        ctx.localSandbox === true
          ? {
              localSandbox: true,
              localSandboxNetwork: ctx.localSandboxNetwork === true,
              workingDirectory: ctx.workingDirectory,
            }
          : undefined,
      );

      if (result.success) {
        return { content: result.content, state: result.state, success: true };
      }

      return {
        content: result.content,
        error: { message: result.content, type: 'PluginServerError' },
        success: false,
      };
    } catch (e) {
      const err = e as Error;
      return {
        error: { body: e, message: err.message, type: 'PluginServerError' },
        success: false,
      };
    }
  };

  activateSkill = async (
    params: ActivateSkillParams,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    try {
      if (ctx.signal?.aborted) {
        return { stop: true, success: false };
      }

      const result = await this.getRuntime(ctx).activateSkill(params);

      if (result.success) {
        return { content: result.content, state: result.state, success: true };
      }

      return {
        content: result.content,
        error: { message: result.content, type: 'PluginServerError' },
        success: false,
      };
    } catch (e) {
      const err = e as Error;
      return {
        error: { body: e, message: err.message, type: 'PluginServerError' },
        success: false,
      };
    }
  };

  readReference = async (
    params: ReadReferenceParams,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    try {
      if (ctx.signal?.aborted) {
        return { stop: true, success: false };
      }

      const result = await this.getRuntime(ctx).readReference(params);

      if (result.success) {
        return { content: result.content, state: result.state, success: true };
      }

      return {
        content: result.content,
        error: { message: result.content, type: 'PluginServerError' },
        success: false,
      };
    } catch (e) {
      const err = e as Error;
      return {
        error: { body: e, message: err.message, type: 'PluginServerError' },
        success: false,
      };
    }
  };

  getCommandOutput = async (
    params: GetCommandOutputParams,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    try {
      if (ctx.signal?.aborted) {
        return { stop: true, success: false };
      }

      const result = await this.getRuntime(ctx).getCommandOutput(params);

      if (result.success) {
        return { content: result.content, state: result.state, success: true };
      }

      return {
        content: result.content,
        error: { message: result.content, type: 'PluginServerError' },
        success: false,
      };
    } catch (e) {
      const err = e as Error;
      return {
        error: { body: e, message: err.message, type: 'PluginServerError' },
        success: false,
      };
    }
  };

  runCommand = async (
    params: RunCommandParams,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    try {
      if (ctx.signal?.aborted) {
        return { stop: true, success: false };
      }

      const result = await this.getRuntime(ctx).runCommand(params);

      if (result.success) {
        return { content: result.content, state: result.state, success: true };
      }

      return {
        content: result.content,
        error: { message: result.content, type: 'PluginServerError' },
        success: false,
      };
    } catch (e) {
      const err = e as Error;
      return {
        error: { body: e, message: err.message, type: 'PluginServerError' },
        success: false,
      };
    }
  };

  exportFile = async (
    params: ExportFileParams,
    ctx: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    try {
      if (ctx.signal?.aborted) {
        return { stop: true, success: false };
      }

      const result = await this.getRuntime(ctx).exportFile(params);

      if (result.success) {
        return { content: result.content, state: result.state, success: true };
      }

      return {
        content: result.content,
        error: { message: result.content, type: 'PluginServerError' },
        success: false,
      };
    } catch (e) {
      const err = e as Error;
      return {
        error: { body: e, message: err.message, type: 'PluginServerError' },
        success: false,
      };
    }
  };

  /**
   * Result funnel for the authoring APIs: a registry refusal keeps its code
   * (`NAME_TAKEN`, `STALE`, …) as `error.type`, so the UI and the model see
   * the same stable reason the server runtime reports.
   */
  private toAuthoringResult(output: BuiltinServerRuntimeOutput): BuiltinToolResult {
    const errorMessage =
      typeof output.error?.message === 'string' ? output.error.message : undefined;
    const content = output.content || errorMessage || 'Tool execution failed';

    if (output.success) return { content, state: output.state, success: true };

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
  }

  private runAuthoring = async (
    ctx: BuiltinToolContext,
    call: (runtime: SkillsExecutionRuntime) => Promise<BuiltinServerRuntimeOutput>,
  ): Promise<BuiltinToolResult> => {
    if (ctx.signal?.aborted) return { stop: true, success: false };

    try {
      return this.toAuthoringResult(await call(this.getRuntime(ctx)));
    } catch (e) {
      const err = e as Error;
      return {
        content: err.message,
        error: { body: e, message: err.message, type: 'PluginServerError' },
        success: false,
      };
    }
  };

  listSkills = async (params: ListSkillsArgs, ctx: BuiltinToolContext) =>
    this.runAuthoring(ctx, (runtime) => runtime.listSkills(params));

  getSkill = async (params: GetSkillArgs, ctx: BuiltinToolContext) =>
    this.runAuthoring(ctx, (runtime) => runtime.getSkill(params));

  createSkill = async (params: CreateSkillArgs, ctx: BuiltinToolContext) =>
    this.runSkillWrite(SkillsApiName.createSkill, ctx, (runtime) => runtime.createSkill(params));

  updateSkill = async (params: UpdateSkillArgs, ctx: BuiltinToolContext) =>
    this.runSkillWrite(SkillsApiName.updateSkill, ctx, (runtime) => runtime.updateSkill(params));

  /** The client runtime never fires `onAfterCall`, so a write made here reports itself. */
  private runSkillWrite = async (
    apiName: string,
    ctx: BuiltinToolContext,
    call: (runtime: SkillsExecutionRuntime) => Promise<BuiltinServerRuntimeOutput>,
  ): Promise<BuiltinToolResult> => {
    const result = await this.runAuthoring(ctx, call);
    void this.notifySkillWritten(apiName, result, ctx.agentId);
    return result;
  };

  private notifySkillWritten = async (
    apiName: string,
    result: BuiltinToolResult,
    runAgentId?: string,
  ): Promise<void> => {
    if (!result.success || !SKILL_AUTHORING_WRITE_API_NAMES.has(apiName)) return;

    // Authoring always writes for the run's own agent; a CLI agent's result has no state.
    const state = result.state as Partial<AgentSkillWriteState> | undefined;
    const agentId = state?.agentId ?? runAgentId;
    if (!agentId) return;

    try {
      await this.options.onSkillWritten?.({ agentId, skillId: state?.id });
    } catch (error) {
      console.error('[SkillsExecutor] Failed to refresh skills after a write:', error);
    }
  };

  onAfterCall = async ({ agentId, apiName, result }: ToolAfterCallContext): Promise<void> => {
    await this.notifySkillWritten(apiName, result, agentId);
  };
}

export { SkillsExecutor };
