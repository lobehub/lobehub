import type {
  McpElicitationCheckpoint,
  McpElicitationContinuation,
} from '@lobechat/mcp-elicitation';
import type { ElicitRequestParams, ElicitResult } from '@modelcontextprotocol/client';

/** Private extension state. Never include it in a tool result or logger. */
export type RemoteTask = {
  taskId: string;
  createdAt?: number;
  updatedAt?: number;
  failedReads?: number;
  expiresAt: number;
  intervalMs: number;
  status: 'working' | 'input_required';
  round?: number;
};
export type McpPause = {
  binding: string;
  checkpoint?: McpElicitationCheckpoint;
  legacySession?: boolean;
  /** Private digest of the remote output contract at first dispatch. */
  outputDigest?: string;
  remote?: RemoteTask;
};
export type McpContinuation = McpPause & {
  continuation?: McpElicitationContinuation;
  cancel?: boolean;
};
export type McpInteraction = {
  resume?: McpContinuation;
  requestLegacy: (
    binding: string,
    request: ElicitRequestParams,
    signal: AbortSignal,
  ) => Promise<ElicitResult>;
  suspend: (pause: McpPause) => Promise<void>;
};
/** Internal signal that a durable checkpoint took ownership of the call. */
export class McpSuspended extends Error {
  constructor() {
    super('External tool is awaiting the host');
  }
}

/** The remote handle has expired. The tool may already have run. */
export class McpTaskExpired extends Error {
  constructor() {
    super('MCP task expired');
  }
}
