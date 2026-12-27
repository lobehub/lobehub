import type { ChatTopicMetadata } from '@lobechat/types';

/**
 * A run that opens a NEW conversation and carries `extensions`: parameters a
 * deployment defines for itself (`lh topic send --new --ext key=value`). Asked
 * once, before anything of the conversation is written.
 */
export interface ExecAgentExtensionsRequest {
  agentId: string;
  /** The device (gateway `deviceId`) the new conversation is bound to, if any. */
  deviceId?: string;
  /** Free-form `key → value` pairs; keys a deployment does not know are ignored. */
  extensions: Record<string, string>;
  /** The heterogeneous agent type (e.g. `claude-code`); unset for a built-in agent. */
  heterogeneousType?: string;
  userId: string;
  /** Set for a run in a workspace. */
  workspaceId?: string;
}

export interface ExecAgentExtensionsResult {
  /**
   * Why the deployment refuses the parameters, fit to show the caller. The run
   * is refused and nothing is written.
   */
  refusal?: string;
  /** Metadata the new topic is created with. Keys the server sets itself win. */
  topicMetadata?: Partial<ChatTopicMetadata>;
}

/**
 * Deployment-specific parameters of a new conversation. The open-source build
 * defines none and ignores them all; a deployment overrides this module
 * through its own `@/business/server/...` mapping.
 */
export const resolveExecAgentExtensions = async (
  _request: ExecAgentExtensionsRequest,
): Promise<ExecAgentExtensionsResult> => ({});
