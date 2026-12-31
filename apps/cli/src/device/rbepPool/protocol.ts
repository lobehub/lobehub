import os from 'node:os';
import path from 'node:path';

import { resolveCliDirName } from '../../constants/identity';

export const RBEP_POOL_PROTOCOL_VERSION = 1;

export const getPoolHomeDir = () => path.join(os.homedir(), resolveCliDirName());
export const getPoolLogPath = (home: string) => path.join(home, 'rbep-pool.log');

export interface PoolTarget {
  deviceId: string;
  gatewayUrl: string;
  token: string;
  workspaceId?: string;
}

export type PoolErrorCode =
  | 'bad_request'
  | 'connect_failed'
  | 'exec_failed'
  | 'fs_failed'
  | 'host_unavailable'
  | 'stopping'
  | 'unauthorized'
  | 'unsupported_version';

export interface PoolCacheEntry {
  key: string;
  ttlMs: number;
  value: string;
}

export type PoolRequest =
  | { op: 'ping' }
  | { op: 'status' }
  | { op: 'shutdown' }
  | { op: 'prewarm'; target: PoolTarget }
  | { keys: string[]; op: 'cache_get' }
  | { entries: PoolCacheEntry[]; op: 'cache_set' }
  | { keys: string[]; op: 'cache_delete' }
  | {
      cwd?: string;
      imageDir?: string;
      limit?: number;
      offset?: number;
      op: 'fs_read';
      paths: string[];
      raw?: boolean;
      target: PoolTarget;
    }
  | {
      cwd?: string;
      dryRun?: boolean;
      newString: string;
      oldString: string;
      op: 'fs_edit';
      path: string;
      replaceAll?: boolean;
      target: PoolTarget;
    }
  | {
      append?: boolean;
      contentBase64?: string;
      contentFilePath?: string;
      cwd?: string;
      mkdir?: boolean;
      op: 'fs_write';
      path: string;
      target: PoolTarget;
    }
  | {
      cwd?: string;
      dst: string;
      op: 'fs_cp';
      src: string;
      target: PoolTarget;
    }
  | {
      op: 'fs_context';
      path?: string;
      target: PoolTarget;
    }
  | {
      agentFilesSessionKey?: string;
      argv: string[];
      /** See `RemoteDeviceExecOptions.credentialTicket`. */
      credentialTicket?: string;
      cwd?: string;
      env?: Record<string, string>;
      op: 'exec';
      target: PoolTarget;
      tty?: { cols: number; rows: number };
      wantAgentFiles?: boolean;
    };

export type PoolRequestEnvelope = PoolRequest & {
  token: string;
  version: number;
};

export interface PoolSessionSummary {
  activeOps: number;
  deviceId: string;
  expiresAt: string;
  gatewayUrl: string;
  idleMs: number;
  workspaceId?: string;
}

export interface PoolHostStatus {
  endpoint: string;
  pid: number;
  sessions: PoolSessionSummary[];
  startedAt: string;
  version: string;
}

export type PoolResponse<T = unknown> =
  { ok: true; result: T } | { code: PoolErrorCode; error: string; ok: false };

/** Client -> Host stream frames after an `exec` request is accepted. */
export type PoolExecClientFrame =
  | { data: string; kind: 'stdin' }
  | { kind: 'stdin_eof' }
  | { cols: number; kind: 'resize'; rows: number }
  | { kind: 'signal'; signal: string };

/** Host -> Client stream frames after an `exec` request is accepted. */
export type PoolExecServerFrame =
  | { data: string; kind: 'stdout' }
  | { data: string; kind: 'stderr' }
  | { data: string; kind: 'agent_files'; rendered?: string }
  | { closeMessage?: string; code: number; kind: 'exited' };
