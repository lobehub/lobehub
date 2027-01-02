import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { refreshCodexJwtFiles } from '@lobechat/heterogeneous-agents/spawn';

import { JWT_FILE_ENV } from '../auth/envJwt';
import { log } from './logger';

/** Renew this long before expiry, so a slow or failed attempt still has room to retry. */
const RENEW_BEFORE_EXPIRY_MS = 60 * 60 * 1000;
const RETRY_DELAY_MS = 60 * 1000;
const MIN_DELAY_MS = 30 * 1000;

/**
 * The server will never renew after these: the token is gone, out of scope, the
 * run ended, or the server predates the renewal endpoint.
 */
const TERMINAL_CODES = new Set(['CONFLICT', 'FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED']);

interface OperationTokenRenewalOptions {
  operationId: string;
  renew: (operationId: string) => Promise<{ jwt: string }>;
}

interface RunJwtFile {
  cleanup: () => void;
  path: string;
  write: (jwt: string) => void;
}

/** Expiry of a server-minted operation token; undefined for any other credential. */
const readOperationTokenExpiry = (jwt: string): number | undefined => {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8'));
    return payload?.purpose === 'hetero-operation' && typeof payload.exp === 'number'
      ? payload.exp * 1000
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Create a per-run private (0700 dir / 0600 file) JWT file and expose its path
 * in `LOBEHUB_JWT_FILE` so every spawned agent (Claude Code, ACP runtimes, DSH,
 * Pi, etc.) and its nested `lh` invocations pick up renewed tokens even though
 * their inherited `LOBEHUB_JWT` env var is frozen at spawn time.
 */
const createRunJwtFile = (initialJwt: string): RunJwtFile | undefined => {
  let dir: string;
  try {
    dir = mkdtempSync(path.join(tmpdir(), 'lobehub-op-jwt-'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.warn(`Could not create run JWT file directory: ${message}`);
    return undefined;
  }

  const filePath = path.join(dir, 'jwt');
  const hadPrevious = Object.prototype.hasOwnProperty.call(process.env, JWT_FILE_ENV);
  const previousValue = process.env[JWT_FILE_ENV];
  let removed = false;
  let writeSeq = 0;

  const removeSync = () => {
    if (removed) return;
    removed = true;
    try {
      rmSync(dir, { force: true, recursive: true });
    } catch {
      // best-effort
    }
  };

  process.once('exit', removeSync);

  try {
    writeFileSync(filePath, initialJwt, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  } catch (error) {
    process.off('exit', removeSync);
    removeSync();
    const message = error instanceof Error ? error.message : String(error);
    log.warn(`Could not write run JWT file: ${message}`);
    return undefined;
  }

  process.env[JWT_FILE_ENV] = filePath;

  return {
    cleanup: () => {
      process.off('exit', removeSync);
      if (process.env[JWT_FILE_ENV] === filePath) {
        if (hadPrevious && previousValue !== undefined) {
          process.env[JWT_FILE_ENV] = previousValue;
        } else {
          delete process.env[JWT_FILE_ENV];
        }
      }
      removeSync();
    },
    path: filePath,
    write: (jwt: string) => {
      if (removed) return;
      const tmpPath = `${filePath}.${process.pid}.${++writeSeq}.tmp`;
      try {
        writeFileSync(tmpPath, jwt, { encoding: 'utf8', mode: 0o600 });
        renameSync(tmpPath, filePath);
      } catch (error) {
        try {
          rmSync(tmpPath, { force: true });
        } catch {
          // best-effort
        }
        const message = error instanceof Error ? error.message : String(error);
        log.warn(`Could not refresh run JWT file: ${message}`);
      }
    },
  };
};

/**
 * Keep the operation token of a long `hetero exec` run valid.
 *
 * The server signs it for four hours, and a Goal Task can run far longer. Once
 * it expires every ingest is rejected — heartbeats included — so the lease stops
 * renewing and the server reclaims the operation as abandoned while the agent is
 * still working. Renewing writes the new token back to `LOBEHUB_JWT` (which the
 * host's tRPC clients read on every request), to the run's `LOBEHUB_JWT_FILE`
 * (which every spawned agent's nested `lh` commands read instead of their frozen
 * inherited `LOBEHUB_JWT`), and into any Codex JWT files.
 *
 * Only a `hetero-operation` token is renewed. A desktop run authenticates with
 * its own session token, which has its own refresh flow.
 */
export const createOperationTokenRenewal = ({
  operationId,
  renew,
}: OperationTokenRenewalOptions) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => void attempt(), Math.max(delayMs, MIN_DELAY_MS));
    timer.unref?.();
  };

  const scheduleFromCurrentToken = () => {
    const jwt = process.env.LOBEHUB_JWT;
    const expiresAt = jwt ? readOperationTokenExpiry(jwt) : undefined;
    if (expiresAt === undefined) return false;
    schedule(expiresAt - RENEW_BEFORE_EXPIRY_MS - Date.now());
    return true;
  };

  const active = scheduleFromCurrentToken();
  const runJwtFile =
    active && process.env.LOBEHUB_JWT ? createRunJwtFile(process.env.LOBEHUB_JWT) : undefined;

  const attempt = async () => {
    try {
      const { jwt } = await renew(operationId);
      if (stopped) return;
      process.env.LOBEHUB_JWT = jwt;
      // Spawned agents inherit a frozen `LOBEHUB_JWT` env var; refresh the
      // shared `LOBEHUB_JWT_FILE` (and Codex's shell-policy JWT files) so
      // nested `lh` invocations pick up the renewed token.
      runJwtFile?.write(jwt);
      await refreshCodexJwtFiles(jwt);
      scheduleFromCurrentToken();
    } catch (error) {
      const code = (error as { data?: { code?: string } } | null)?.data?.code;
      const message = error instanceof Error ? error.message : String(error);
      if (code && TERMINAL_CODES.has(code)) {
        log.warn(`Operation token can no longer be renewed (${code}): ${message}`);
        return;
      }
      log.warn(`Could not renew the operation token, retrying: ${message}`);
      schedule(RETRY_DELAY_MS);
    }
  };

  return {
    /** Whether this run holds a token that gets renewed at all. */
    active,
    /** Path of the per-run `LOBEHUB_JWT_FILE` exported to child agents, if created. */
    jwtFilePath: runJwtFile?.path,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      runJwtFile?.cleanup();
    },
  };
};
