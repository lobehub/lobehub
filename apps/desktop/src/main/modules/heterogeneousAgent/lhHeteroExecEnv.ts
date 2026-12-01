import {
  buildClaudeCodeEntrypointEnv,
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  stripAllRunIdentity,
  stripInheritedRunIdentity,
} from '@lobechat/heterogeneous-agents/protocol';

import { withEmbeddedCliEnv } from '@/modules/cliEmbedding';

export interface LhHeteroExecEnvParams {
  /** Account-routing env (`CLAUDE_CONFIG_DIR` of the routed login), if any. */
  accountEnv?: Record<string, string>;
  /** Inherited env keys that would outrank `accountEnv`'s installed credential. */
  accountUnsetEnv?: readonly string[];
  agentId?: string;
  assistantMessageId?: string;
  jwt: string;
  operationId: string;
  /** Network-proxy env from the desktop settings. */
  proxyEnv: Record<string, string>;
  serverUrl: string;
  topicId: string;
  /** Topic/run workspace — forwarded as `LOBEHUB_WORKSPACE_ID` for ingest. */
  workspaceId?: string;
}

const withoutKeys = <T extends Record<string, unknown>>(env: T, keys?: readonly string[]): T => {
  if (!keys?.length) return env;
  const next = { ...env };
  for (const key of keys) delete next[key];
  return next;
};

/** Env for the embedded `lh hetero exec` a gateway-dispatched run spawns. */
export const buildLhHeteroExecEnv = (params: LhHeteroExecEnvParams) => ({
  // Never inherit the launcher's run identity (or JWT file) for a dispatched run.
  ...withoutKeys(
    withEmbeddedCliEnv(stripInheritedRunIdentity(process.env)),
    params.accountUnsetEnv,
  ),
  ...params.proxyEnv,
  ELECTRON_RUN_AS_NODE: '1',
  [HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV]: '1',
  ...(params.agentId ? { LOBEHUB_AGENT_ID: params.agentId } : {}),
  LOBEHUB_JWT: params.jwt,
  LOBEHUB_OPERATION_ID: params.operationId,
  LOBEHUB_TOPIC_ID: params.topicId,
  ...(params.assistantMessageId ? { LOBEHUB_ASSISTANT_MESSAGE_ID: params.assistantMessageId } : {}),
  LOBEHUB_SERVER: params.serverUrl,
  // Same reason `runHeteroTask` injects this for notify: without it the
  // CLI's heteroIngest/heteroFinish fall back to personal scope and the
  // workspace topic 404s (empty assistant, topic stuck `running`).
  ...(params.workspaceId ? { LOBEHUB_WORKSPACE_ID: params.workspaceId } : {}),
  ...params.accountEnv,
});

/**
 * Env for a prewarmed embedded `lh hetero exec`: the dispatch env without any
 * run identity (the claim brings it) and on the desktop's own login.
 */
export const buildLhHeteroExecSpareEnv = (params: {
  claudeCodeEntrypoint?: string;
  proxyEnv: Record<string, string>;
}) => ({
  ...withEmbeddedCliEnv(stripAllRunIdentity(process.env)),
  ...params.proxyEnv,
  ELECTRON_RUN_AS_NODE: '1',
  [HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV]: '1',
  ...buildClaudeCodeEntrypointEnv(params.claudeCodeEntrypoint),
});
