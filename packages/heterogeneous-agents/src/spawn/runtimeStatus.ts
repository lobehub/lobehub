/** Lifecycle state a host-side harness session reports to the renderer. */
export type HeterogeneousAgentRuntimeState =
  'starting' | 'running' | 'monitoring' | 'idle' | 'stale' | 'closing' | 'closed' | 'error';

export interface HeterogeneousAgentRuntimeTask {
  description?: string;
  lastEventAt: number;
  startedAt: number;
  taskId: string;
  toolUseId?: string;
  type?: string;
}

/** Runtime status every long-lived harness session (SDK, ACP, app server, RPC) emits. */
export interface HeterogeneousAgentRuntimeStatus {
  activeTasks: HeterogeneousAgentRuntimeTask[];
  idleDeadlineAt?: number;
  lastEventAt: number;
  operationId?: string;
  sessionId: string;
  staleDeadlineAt?: number;
  state: HeterogeneousAgentRuntimeState;
  transport:
    | 'acp-stdio'
    | 'antigravity-acp'
    | 'claude-sdk'
    | 'cli-spawn'
    | 'codex-app-server'
    | 'copilot-acp'
    | 'cursor-acp'
    | 'droid-acp'
    | 'devin-acp'
    | 'pi-rpc'
    | 'trae-acp';
}
