import { readFile } from 'node:fs/promises';

import { isGoOperation } from '@lobechat/const/operationId';

import type { ExecutionSnapshot } from '../types';
import { FileSnapshotStore } from './file-store';
import { buildRemoteUrl, isOperationId, loadBaseUrl, RemoteSnapshotStore } from './remote-store';

export interface LoadSnapshotOptions {
  /**
   * Download the snapshot from `TRACING_BASE_URL` when the target is an
   * operation id that is neither recorded locally nor already in the
   * `_remote/` cache. Off by default so read-only callers never hit network.
   */
  allowDownload?: boolean;
  /**
   * Leaf directory holding the snapshots, resolved against `rootDir`. Defaults
   * to `.agent-tracing`; the CLI passes its own (`~/.lobehub/traces`).
   */
  dirName?: string;
  /**
   * Resolve the download URL for an operation id, instead of building one from
   * `TRACING_BASE_URL`. Lets an authenticated caller (`lh`) reach the object
   * through the LobeHub server — which knows the key from
   * `agent_operations.trace_s3_key` and signs it for the caller's own scope —
   * so no public bucket domain has to be configured. Returning `null` falls
   * back to `TRACING_BASE_URL` for runs of the previous engine only. Those of the
   * Go engine need a fresh authorization each time, and are never cached. An
   * explicitly named JSON file still works offline.
   */
  resolveDownloadUrl?: (operationId: string) => Promise<string | null>;
  /** Root that the snapshot directory resolves against. Defaults to `process.cwd()`. */
  rootDir?: string;
}

export class AmbiguousSnapshotIdError extends Error {
  constructor(
    readonly prefix: string,
    readonly matches: string[],
  ) {
    super(
      `Ambiguous id prefix "${prefix}" — ${matches.length} cached snapshots match. ` +
        `Re-run with the full operation id.`,
    );
    this.name = 'AmbiguousSnapshotIdError';
  }
}

export class MissingTracingBaseUrlError extends Error {
  constructor(readonly operationId: string) {
    super(
      `Snapshot ${operationId} is not available locally and TRACING_BASE_URL is not configured.\n` +
        'Set it via:\n' +
        '  1. Environment variable: export TRACING_BASE_URL=https://<bucket-domain>/agent-traces\n' +
        '  2. File: .agent-tracing/.env with TRACING_BASE_URL=https://...',
    );
    this.name = 'MissingTracingBaseUrlError';
  }
}

/** Where the bucket of `TRACING_BASE_URL` has the finished trace of either engine. */
const publicUrl = (rootDir?: string) => async (operationId: string) => {
  const baseUrl = await loadBaseUrl(rootDir);
  if (!baseUrl) throw new MissingTracingBaseUrlError(operationId);

  const url = buildRemoteUrl(baseUrl, operationId);
  if (!url) throw new Error(`Failed to parse operation ID: ${operationId}`);
  return url;
};

const isUrl = (target: string) => target.startsWith('http://') || target.startsWith('https://');

/**
 * Resolve one snapshot from a CLI-style target, in the order callers expect:
 * a `.json` path, an http(s) URL, a full operation id (local store → `_remote/`
 * cache → optional download), an `op_` prefix matched against the cache, a
 * traceId, `latest`, or nothing (latest local).
 *
 * Shared by the `agent-tracing` CLI and by `lh trace`, which needs the same
 * resolution but reaches the model through the authenticated LobeHub server.
 */
export async function loadSnapshot(
  target?: string,
  options: LoadSnapshotOptions = {},
): Promise<ExecutionSnapshot | undefined> {
  const { allowDownload = false, dirName, resolveDownloadUrl, rootDir } = options;

  if (target?.endsWith('.json') && !isUrl(target)) {
    return JSON.parse(await readFile(target, 'utf8')) as ExecutionSnapshot;
  }

  if (target && isUrl(target)) {
    const res = await fetch(target);
    if (!res.ok) {
      throw new Error(
        `Failed to fetch snapshot: ${res.status} ${res.statusText}\n  URL: ${target}`,
      );
    }
    return (await res.json()) as ExecutionSnapshot;
  }

  // A workspace can change or revoke access even after the archive is complete.
  // Whoever has a session asks it every time. Keep explicit files offline.
  if (target && isGoOperation(target)) {
    if (!allowDownload) return;
    const url = await (resolveDownloadUrl ?? publicUrl(rootDir))(target);
    return url ? new RemoteSnapshotStore(rootDir).fetch(url, target) : undefined;
  }

  const local = await new FileSnapshotStore(rootDir, dirName).get(target ?? 'latest');
  if (local) return local;

  if (!target) return undefined;

  const remote = new RemoteSnapshotStore(rootDir);

  if (isOperationId(target)) {
    const cached = await remote.getCached(target);
    if (cached) return cached;

    if (!allowDownload) return undefined;

    const signedUrl = await resolveDownloadUrl?.(target);
    if (signedUrl) return remote.fetch(signedUrl, target);

    return remote.fetch(await publicUrl(rootDir)(target), target);
  }

  // Partial op id (e.g. `op_<timestamp>`): resolve against the `_remote/` cache
  // so callers don't have to paste the full `op_..._agt_..._tpc_..._<suffix>`.
  if (target.startsWith('op_')) {
    const matches = await remote.findCachedByPrefix(target);
    if (matches.length === 1) return (await remote.getCached(matches[0])) ?? undefined;
    if (matches.length > 1) throw new AmbiguousSnapshotIdError(target, matches);
  }

  return undefined;
}
