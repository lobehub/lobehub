import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import type { McpQuestion } from '@/server/services/toolExecution/types';

import { open, seal } from './seal';

/** Plugin state of a command that outlived its wait window. */
export interface ShellWait extends Record<string, unknown> {
  asyncShell: { commandId?: string; timeoutMs?: number };
}

/** What this server needs to go on with a call, for any of its replicas. */
export type Continuation =
  /** The MCP call has ended with a question. It is made again with the answer. */
  | { kind: 'mcp'; question: McpQuestion }
  /**
   * The MCP server asked while its call is still open. Only the process that
   * holds the connection can go on, so the answer is handed to it.
   */
  | {
      executionId: string;
      /** Which reply of the call the question was. */
      index: number;
      kind: 'mcp-open';
      requests: McpQuestion['requests'];
    }
  /** A device command that reports by itself. Used when it never does. */
  | { kind: 'shell'; state: ShellWait };

const context = (deployment: GoAgentRuntimeDeployment, turnId: string, dispatchId: string) => [
  'continuation',
  deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
  turnId,
  dispatchId,
];

export const sealContinuation = (
  deployment: GoAgentRuntimeDeployment,
  turnId: string,
  dispatchId: string,
  value: Continuation,
) => seal(context(deployment, turnId, dispatchId), value);

export const openContinuation = (
  deployment: GoAgentRuntimeDeployment,
  turnId: string,
  dispatchId: string,
  value: Uint8Array,
) => open<Continuation>(context(deployment, turnId, dispatchId), value);
