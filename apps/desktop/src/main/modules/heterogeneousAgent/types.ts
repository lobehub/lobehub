import type { AgentInputPlan, AgentPromptInput } from '@lobechat/heterogeneous-agents/spawn';
import type { HeteroPermissionMode } from '@lobechat/types';

export interface HeterogeneousAgentImageAttachment {
  id: string;
  url: string;
}

export interface HeterogeneousAgentBuildPlan {
  args: string[];
  /**
   * Keep stdin open after the prompt for as long as the session can use it
   * (Claude Code, always): the channel for control requests and mid-run messages.
   */
  liveInput?: boolean;
  stdinPayload?: string;
}

export interface HeterogeneousAgentBuildPlanHelpers {
  buildAgentInput: (agentType: string, input: AgentPromptInput) => Promise<AgentInputPlan>;
}

export interface HeterogeneousAgentBuildPlanParams {
  args: string[];
  /** CLI version spawn preflight detected, when known. */
  cliVersion?: string;
  /** Directory the CLI runs in (Codex pins a resumed thread to it). */
  cwd?: string;
  helpers: HeterogeneousAgentBuildPlanHelpers;
  /**
   * Optional path to an MCP config JSON written by the controller (e.g. for
   * the local `lobe_cc` AskUserQuestion server). Harnesses that recognize the
   * field append `--mcp-config <path>`; others ignore it.
   */
  mcpConfigPath?: string;
  /**
   * (Claude Code) Permission mode. Absent: every
   * action is allowed.
   */
  permissionMode?: HeteroPermissionMode;
  /**
   * (Claude Code) The host answers prompts (an AskUserBridge is up). Without,
   * a picked mode fails closed: print mode denies what it would ask about.
   */
  permissionPrompts?: boolean;
  promptInput: AgentPromptInput;
  resumeSessionId?: string;
}

export type {
  HarnessRuntime,
  PrepareProviderBindingContext,
  PrepareServerDefaultBindingContext,
  ProviderBindingFilePlan,
  ProviderBindingPlan,
} from '@lobechat/heterogeneous-agents/spawn';
