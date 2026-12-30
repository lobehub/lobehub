import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

import { isGoOperation } from '@lobechat/const/operationId';

import type { ExecutionSnapshot } from '../types';

/**
 * `zlib.zstdDecompress` only exists from Node 22.15. Resolved lazily rather
 * than promisified at module scope so that importing this file — which the
 * `lh` command tree does at startup — cannot crash the whole CLI on an older
 * runtime, and so the failure names the actual requirement.
 */
const decompressZstd = async (buf: Buffer): Promise<Buffer> => {
  if (typeof zlib.zstdDecompress !== 'function') {
    throw new Error(
      'Reading a compressed trace snapshot requires Node >= 22.15 (node:zlib zstd support). ' +
        `Current runtime: ${process.version}.`,
    );
  }
  return promisify(zlib.zstdDecompress)(buf);
};

const REMOTE_DIR = '_remote';
const ENV_FILE = '.env';
const DEFAULT_DIR = '.agent-tracing';
const ZSTD_SUFFIX = '.json.zst';
const LEGACY_SUFFIX = '.json';

// Zstd frame magic number — first 4 bytes of any zstd-compressed stream.
// https://datatracker.ietf.org/doc/html/rfc8478#section-3.1.1
function isZstdFrame(buf: Buffer): boolean {
  return (
    buf.length >= 4 && buf[0] === 0x28 && buf[1] === 0xb5 && buf[2] === 0x2f && buf[3] === 0xfd
  );
}

/**
 * Parse an operation ID to extract agentId and topicId for URL construction.
 *
 * Format: op_{timestamp}_agt_{agentHash}_tpc_{topicHash}_{suffix}
 * Example: op_1775743208456_agt_6OfrfD6sRP2x_tpc_lMs3V4bpXa5x_9fRnPApi
 */
export function parseOperationId(opId: string): {
  agentId: string;
  operationId: string;
  topicId: string;
} | null {
  const agtMatch = opId.match(/(agt_[A-Za-z0-9]+)/);
  const tpcMatch = opId.match(/(tpc_[A-Za-z0-9]+)/);
  if (!agtMatch || !tpcMatch) return null;
  return { agentId: agtMatch[1], operationId: opId, topicId: tpcMatch[1] };
}

export function isOperationId(input: string): boolean {
  return (
    isGoOperation(input) ||
    (input.startsWith('op_') && input.includes('_agt_') && input.includes('_tpc_'))
  );
}

export function buildRemoteUrl(baseUrl: string, opId: string): string | null {
  const parsed = parseOperationId(opId);
  if (!parsed) return null;
  const base = baseUrl.replace(/\/$/, '');
  return `${base}/${parsed.agentId}/${parsed.topicId}/${parsed.operationId}${ZSTD_SUFFIX}`;
}

/**
 * Load TRACING_BASE_URL from environment variable or .agent-tracing/.env file.
 */
export async function loadBaseUrl(rootDir?: string): Promise<string | null> {
  // 1. Check environment variable
  if (process.env.TRACING_BASE_URL) return process.env.TRACING_BASE_URL;

  // 2. Check .agent-tracing/.env
  const dir = path.resolve(rootDir ?? process.cwd(), DEFAULT_DIR);
  const envPath = path.join(dir, ENV_FILE);
  try {
    const content = await fs.readFile(envPath, 'utf8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('#') || !trimmed) continue;
      if (!trimmed.startsWith('TRACING_BASE_URL')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx < 0) continue;
      const value = trimmed
        .slice(eqIdx + 1)
        .trim()
        .replaceAll(/^["']|["']$/g, '');
      if (value) return value;
    }
  } catch {
    // no .env file
  }
  return null;
}

export class RemoteSnapshotStore {
  private cacheDir: string;

  constructor(rootDir?: string) {
    this.cacheDir = path.resolve(rootDir ?? process.cwd(), DEFAULT_DIR, REMOTE_DIR);
  }

  async getCached(operationId: string): Promise<ExecutionSnapshot | null> {
    // An older CLI may have written a private export into a shared cwd.
    if (isGoOperation(operationId)) return null;
    try {
      const filePath = path.join(this.cacheDir, `${operationId}.json`);
      const content = await fs.readFile(filePath, 'utf8');
      return JSON.parse(content) as ExecutionSnapshot;
    } catch {
      return null;
    }
  }

  /**
   * Find cached snapshots whose operation ID starts with the given prefix.
   * Lets callers resolve a partial id like `op_<timestamp>` to the full
   * `op_<timestamp>_agt_..._tpc_..._<suffix>` recorded in `_remote/`.
   */
  async findCachedByPrefix(prefix: string): Promise<string[]> {
    try {
      const entries = await fs.readdir(this.cacheDir);
      const suffix = '.json';
      return entries
        .filter(
          (f) =>
            f.endsWith(suffix) &&
            f.startsWith(prefix) &&
            !isGoOperation(f.slice(0, -suffix.length)),
        )
        .map((f) => f.slice(0, -suffix.length))
        .sort();
    } catch {
      return [];
    }
  }

  async fetch(url: string, operationId: string): Promise<ExecutionSnapshot> {
    // Check cache first
    const cached = await this.getCached(operationId);
    if (cached) {
      console.error(`✓ Loaded from cache: _remote/${operationId}.json`);
      return cached;
    }

    // Download. New uploads are zstd-compressed (`.json.zst`) but objects from
    // before the rollout remain at the legacy `.json` key, so try the primary
    // URL first and fall back to the legacy sibling on any non-OK response.
    // A Go download is a signed URL for the caller's own session.
    const isGo = isGoOperation(operationId);
    console.error(`↓ Downloading: ${isGo ? operationId : url}`);
    let res = await fetch(url);
    if (!res.ok && !isGo && url.endsWith(ZSTD_SUFFIX)) {
      const legacyUrl = url.slice(0, -ZSTD_SUFFIX.length) + LEGACY_SUFFIX;
      console.error(`↻ Trying legacy key: ${legacyUrl}`);
      const legacyRes = await fetch(legacyUrl);
      if (legacyRes.ok) res = legacyRes;
    }
    if (!res.ok) {
      throw new Error(
        isGo
          ? `Failed to fetch snapshot for ${operationId}: ${res.status} ${res.statusText}`
          : `Failed to fetch snapshot: ${res.status} ${res.statusText}\n  URL: ${url}`,
      );
    }
    // Sniff the zstd frame magic so the body is decoded by content, not URL
    // suffix — keeps legacy `.json` snapshots working alongside compressed ones.
    const body = Buffer.from(await res.arrayBuffer());
    const decoded = isZstdFrame(body) ? await decompressZstd(body) : body;
    const snapshot = JSON.parse(decoded.toString('utf8')) as ExecutionSnapshot;

    if (isGo) {
      if (snapshot.operationId !== operationId)
        throw new Error('Downloaded trace belongs to a different operation');
      return snapshot;
    }

    // Cache locally as plain JSON for easy inspection.
    await fs.mkdir(this.cacheDir, { recursive: true });
    const filePath = path.join(this.cacheDir, `${operationId}.json`);
    await fs.writeFile(filePath, JSON.stringify(snapshot, null, 2), 'utf8');
    console.error(`✓ Cached to: _remote/${operationId}.json`);

    return snapshot;
  }
}
