import { execEmbeddedCli, withEmbeddedCliSession } from '@/modules/embeddedCli';
import { createLogger } from '@/utils/logger';

import { ServiceModule } from './index';

const logger = createLogger('services:RemoteFileUploadService');

/**
 * Budget for the whole upload, retries included. readFile runs under a 30s
 * client deadline; the upload must settle before it so the model gets the
 * degraded `[Image: …] (upload unavailable — …)` result rather than a
 * `client_executor_timeout`. `execFile` kills the child when its share runs
 * out, so nothing keeps uploading after the tool call has returned.
 */
const UPLOAD_DEADLINE_MS = 25_000;
const UPLOAD_MAX_ATTEMPTS = 3;
const UPLOAD_RETRY_BASE_DELAY_MS = 300;
/** Not worth starting an attempt with less time than this left. */
const UPLOAD_MIN_ATTEMPT_MS = 5000;

export interface UploadedFileRecord {
  id: string;
  url: string;
}

export type UploadFailureKind = 'auth' | 'network' | 'storage_quota' | 'unknown';

export interface UploadFailure {
  kind: UploadFailureKind;
  /** The CLI's own error line, e.g. `storage_block:upgrade_required`. */
  reason: string;
}

const MAX_REASON_LENGTH = 300;

const NETWORK_ERROR_PATTERN =
  /fetch failed|network|socket hang up|timed? ?out|econnreset|econnrefused|etimedout|enotfound|eai_again|epipe|und_err|upload failed: 5\d\d/i;
const AUTH_ERROR_PATTERN = /unauthori[sz]ed|no authentication|not logged in|\blogin\b|\b401\b/i;

const COMMAND_LINE_PREFIX = 'Command failed:';

/**
 * Absolute paths (the uploaded file echoed back in e.g. `File not found: …`)
 * are data, not error text — `/tmp/network-diagram.png` is not a network error.
 */
const PATH_TOKEN_PATTERN = /(?<=^|[\s"'(:=])(?:~|[a-z]:)?[/\\][^\s"')]*/gi;

/**
 * Reduce a failed `lh file upload` run to a reason the model can act on. The
 * CLI prints `[ERROR] <message>` on stderr and exits 1; `execFile` folds that
 * into `Command failed: <cmd>\n<stderr>`. Only the CLI's own error line (and
 * the errno code, if any) is classified — never the command line, which
 * carries the file path.
 */
export const describeUploadFailure = (error: unknown): UploadFailure => {
  const raw = error as {
    code?: number | string;
    killed?: boolean;
    message?: string;
    signal?: string;
    stderr?: string;
  };

  if (raw?.killed && raw.signal) {
    return { kind: 'network', reason: 'upload timed out' };
  }

  const output = raw?.stderr?.trim() ? raw.stderr : (raw?.message ?? String(error));
  const errorLine = output
    // eslint-disable-next-line no-control-regex
    .replaceAll(/\u001B\[[\d;]*m/g, '')
    .split('\n')
    .map((line) => line.trim())
    .findLast((line) => line && !line.startsWith(COMMAND_LINE_PREFIX));
  const reason = (errorLine?.replace(/^.*?\[ERROR\]\s*/, '') || 'unknown error').slice(
    0,
    MAX_REASON_LENGTH,
  );

  const classifiable = [
    reason.replaceAll(PATH_TOKEN_PATTERN, ''),
    typeof raw?.code === 'string' ? raw.code : '',
  ].join(' ');

  const storageBlock = classifiable.match(/storage_block:[\w-]+/);
  if (storageBlock) return { kind: 'storage_quota', reason: storageBlock[0] };
  if (AUTH_ERROR_PATTERN.test(classifiable)) return { kind: 'auth', reason };
  if (NETWORK_ERROR_PATTERN.test(classifiable)) return { kind: 'network', reason };

  return { kind: 'unknown', reason };
};

/**
 * Upload local files to the server's file storage from the MAIN process by
 * delegating to the embedded CLI — `lh file upload <path> --json` already
 * implements the whole flow (hash dedup, pre-signed S3 PUT, file record).
 * Only images an agent's `readFile` opens come through here, so each is recorded
 * as a tool result: it stays with its conversation and out of the user's drive.
 */
export default class RemoteFileUploadService extends ServiceModule {
  async uploadLocalFile(filePath: string): Promise<UploadedFileRecord | undefined> {
    const deadline = Date.now() + UPLOAD_DEADLINE_MS;
    const stdout = await withEmbeddedCliSession(this.app, (env) =>
      this.runUploadWithRetry(filePath, env, deadline),
    );

    const record = JSON.parse(stdout.trim()) as Partial<UploadedFileRecord>;
    if (!record?.id || !record.url) {
      logger.warn('CLI upload returned no file record:', { filePath, stdout });
      return undefined;
    }

    return { id: record.id, url: record.url };
  }

  /**
   * Retry only transient network failures (a flaky PUT to object storage);
   * quota, auth and validation rejections fail the same way every time.
   * Every attempt — and the pause before it — comes out of one shared
   * {@link UPLOAD_DEADLINE_MS} budget.
   */
  private async runUploadWithRetry(
    filePath: string,
    env: NodeJS.ProcessEnv,
    deadline: number,
  ): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await execEmbeddedCli(['file', 'upload', filePath, '--json', 'id,url'], {
          env: { ...env, LOBEHUB_UPLOAD_SOURCE: 'tool-result' },
          timeout: Math.max(deadline - Date.now(), 1),
        });
      } catch (error) {
        const failure = describeUploadFailure(error);
        const retryDelay = UPLOAD_RETRY_BASE_DELAY_MS * attempt;
        if (
          failure.kind !== 'network' ||
          attempt >= UPLOAD_MAX_ATTEMPTS ||
          deadline - Date.now() - retryDelay < UPLOAD_MIN_ATTEMPT_MS
        ) {
          throw error;
        }

        logger.warn('Image upload failed, retrying:', {
          attempt,
          filePath,
          reason: failure.reason,
        });
        await new Promise((resolve) => setTimeout(resolve, retryDelay));
      }
    }
  }
}
