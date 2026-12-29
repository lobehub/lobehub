import type { ChildProcess } from 'node:child_process';

import type { HeteroExecImageRef } from '@lobechat/heterogeneous-agents/protocol';
import { HETERO_PREWARM_TTL_MS } from '@lobechat/heterogeneous-agents/protocol';
import type { PrewarmDispatchLaunch, PrewarmSpareSpec } from '@lobechat/heterogeneous-agents/spawn';
import { resolveHeteroSpawnCwd } from '@lobechat/heterogeneous-agents/workingDirectory';
import type {
  CodexCollaborationMode,
  HeteroBuiltinTools,
  HeteroCallerTool,
  HeteroPermissionMode,
} from '@lobechat/types';
import { managedProcessEnvironment, spawnManaged } from '@lobechat/utils/managedProcess';

import { createLogger } from '@/utils/logger';

import { buildLhHeteroExecSpareEnv } from './lhHeteroExecEnv';

const logger = createLogger('modules:heterogeneousAgent:lhHeteroExec');

export type LhHeteroExecAck = { reason?: string; status: 'accepted' | 'rejected' };

/** A gateway-dispatched run of the embedded `lh hetero exec`. */
export interface LhHeteroExecParams {
  accountEnv?: Record<string, string>; // documented on `LhHeteroExecEnvParams`
  accountUnsetEnv?: string[];
  agentId?: string;
  agentType: string;
  /** Resolved `lh hetero exec` wrapper args. */
  args?: string[];
  assistantMessageId?: string;
  builtinTools?: HeteroBuiltinTools;
  callerTools?: HeteroCallerTool[];
  /** Claude Code entrypoint label (already in `accountEnv`); a prewarmed spare sets it too. */
  claudeCodeEntrypoint?: string;
  /** Requester-allowed run credentials or other per-run spawn-time overrides that cannot use a spare. */
  coldOnly?: boolean;
  /** Codex Plan switch, forwarded into the `--input-json` envelope. */
  collaborationMode?: CodexCollaborationMode;
  cwd?: string;
  denyToolPermissions?: boolean;
  /** Image attachments (signed URLs) appended as image content blocks. */
  imageList?: HeteroExecImageRef[];
  jwt: string;
  /**
   * Called once the child process has spawned (pid available). The caller
   * (gateway dispatcher) uses this to register the process so a later
   * `cancelHeteroTask` can kill it by operationId.
   */
  onChildSpawned?: (child: ChildProcess) => void;
  operationId: string;
  permissionMode?: HeteroPermissionMode;
  prompt: string;
  resumeFallbackSystemContext?: string;
  resumeSessionId?: string;
  runtimePrompt?: 'none';
  serverUrl: string;
  systemContext?: string;
  /** See `AgentRunRequestMessage.systemPrompt`. */
  systemPrompt?: string;
  topicId: string;
  /** The run uses a credential or account routing instead of the desktop's own login. */
  usesCredential?: boolean;
  /** Topic/run workspace — forwarded as `LOBEHUB_WORKSPACE_ID` for ingest. */
  workspaceId?: string;
}

/** What prewarming needs to know about a dispatch. */
export const prewarmLaunchOf = (params: LhHeteroExecParams): PrewarmDispatchLaunch => ({
  ...params,
  coldOnly: !!(
    params.coldOnly ||
    params.builtinTools === 'none' ||
    params.callerTools?.length ||
    params.denyToolPermissions ||
    params.runtimePrompt === 'none'
  ),
  usesCredential: !!params.usesCredential,
});

/**
 * Settle a dispatched wrapper's acknowledgement: write the run's input once it
 * spawned (a cold start), or accept it at once (a claimed spare already holds
 * its input). Resolves only after the child either starts or fails to start:
 * Node reports failures such as an inaccessible cwd asynchronously through
 * `error`, so an eager accepted ack would strand the server operation.
 */
export const settleLhHeteroExecStart = (
  child: ChildProcess,
  params: Pick<LhHeteroExecParams, 'onChildSpawned' | 'operationId'>,
  stdinPayload?: string,
): Promise<LhHeteroExecAck> => {
  const { onChildSpawned, operationId } = params;
  if (stdinPayload === undefined) {
    onChildSpawned?.(child);
    return Promise.resolve({ status: 'accepted' });
  }
  return new Promise((resolve) => {
    let settled = false;
    const settle = (result: LhHeteroExecAck) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    child.stdin?.once('error', (err) => {
      logger.error('spawnLhHeteroExec: stdin write failed — op=%s error=%s', operationId, err);
      settle({ reason: err.message, status: 'rejected' });
    });
    child.once('spawn', () => {
      // Register the child with the gateway's platform task registry so a
      // later `cancelHeteroTask` (the user clicking Stop in the web UI) can
      // find and kill this process by operationId.
      onChildSpawned?.(child);
      try {
        child.stdin?.write(stdinPayload);
        child.stdin?.end();
        settle({ status: 'accepted' });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        logger.error('spawnLhHeteroExec: stdin write threw — op=%s error=%s', operationId, reason);
        settle({ reason, status: 'rejected' });
      }
    });
    child.once('error', (err) => {
      logger.error('spawnLhHeteroExec: spawn failed — %s', err.message);
      settle({ reason: err.message, status: 'rejected' });
    });
  });
};

/**
 * Start a prewarmed embedded `lh hetero exec` for `spec`, launched like the
 * dispatch it will serve (`spawnLhHeteroExec`) but with no run identity.
 */
export const spawnLhHeteroExecSpare = (
  spec: PrewarmSpareSpec,
  options: { cliScript: string; proxyEnv: Record<string, string>; rawDumpDir?: string },
): ChildProcess =>
  spawnManaged(
    process.execPath,
    [
      options.cliScript,
      'hetero',
      'exec',
      '--type',
      'claude-code',
      '--prewarm',
      '--prewarm-ttl-ms',
      String(HETERO_PREWARM_TTL_MS),
      '--render',
      'none',
      '--cwd',
      spec.cwd,
      ...(spec.resumeSessionId ? ['--resume', spec.resumeSessionId] : []),
      ...(spec.permissionMode ? ['--prewarm-permission-mode', spec.permissionMode] : []),
      ...(options.rawDumpDir ? ['--raw-dump', options.rawDumpDir] : []),
      ...spec.args,
    ],
    {
      cwd: resolveHeteroSpawnCwd(spec.cwd),
      detached: true,
      env: {
        ...buildLhHeteroExecSpareEnv({
          claudeCodeEntrypoint: spec.claudeCodeEntrypoint,
          proxyEnv: options.proxyEnv,
        }),
        ...managedProcessEnvironment({ label: 'claude-code' }),
      },
      stdio: ['pipe', 'pipe', 'inherit'],
      windowsHide: true,
    },
  );
