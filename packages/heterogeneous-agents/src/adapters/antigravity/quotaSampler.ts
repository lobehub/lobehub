import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

import { isRecord, pickString } from '@lobechat/utils/object';
import { safeParseJSON } from '@lobechat/utils/safeParseJSON';

import { isHeterogeneousAgentAuthRequired } from '../../config';
import { resolveCliSpawnPlan } from '../../spawn/cliSpawn';
import { resolveHeteroSpawnCommand } from '../../spawn/resolveCliCommand';
import { getAntigravitySpawnEnv } from './launch';
import type {
  AntigravityQuotaErrorCode,
  AntigravityQuotaGroup,
  AntigravityQuotaParams,
  AntigravityQuotaSnapshot,
} from './quota';

const execFilePromise = promisify(execFile);

const nonnegative = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** The native command envelope is distinct from a model response. Fail closed on older CLIs. */
export const parseAntigravityQuota = (payload: unknown): AntigravityQuotaGroup[] => {
  if (
    !isRecord(payload) ||
    payload.status !== 'SUCCESS' ||
    !isRecord(payload.command) ||
    payload.command.name !== 'usage' ||
    !isRecord(payload.command.data) ||
    !Array.isArray(payload.command.data.groups)
  ) {
    throw new Error('Antigravity did not return a structured usage command result');
  }

  return payload.command.data.groups.flatMap((group) => {
    if (!isRecord(group) || !pickString(group.name) || !Array.isArray(group.buckets)) return [];
    const seen = new Set<string>();
    const buckets = group.buckets.flatMap((bucket) => {
      if (!isRecord(bucket)) return [];
      const id = pickString(bucket.id);
      if (!id || seen.has(id)) return [];
      seen.add(id);
      const fraction = nonnegative(bucket.remaining_fraction);
      const reset = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
      return [
        {
          disabled: bucket.disabled === true,
          id,
          name: pickString(bucket.name) ?? id,
          remainingAmount: nonnegative(bucket.remaining_amount),
          remainingFraction: fraction !== null && fraction <= 1 ? fraction : null,
          // Unused 100% buckets carry protobuf zero-time ("1970-01-01T00:00:00Z"); ignore <= 0.
          resetsAt: Number.isFinite(reset) && reset > 0 ? reset : null,
          window: pickString(bucket.window) ?? null,
        },
      ];
    });
    return [{ buckets, name: String(group.name) }];
  });
};

const runUsage = async (command: string, args: string[], env: NodeJS.ProcessEnv) => {
  const plan = await resolveCliSpawnPlan(command, args, env);
  const query = execFilePromise(plan.command, plan.args, {
    cwd: tmpdir(),
    encoding: 'utf8',
    env: plan.env ?? env,
    killSignal: 'SIGKILL',
    maxBuffer: 1024 * 1024,
    timeout: 20_000,
    windowsHide: true,
  });
  // A signed-out CLI can print an OAuth URL and then wait for interactive input.
  query.child?.stderr?.on('data', (chunk: string | Buffer) => {
    if (String(chunk).includes('Authentication required. Please visit the URL to log in:')) {
      query.child.kill('SIGKILL');
    }
  });
  const { stdout } = await query;
  const payload = safeParseJSON<unknown>(stdout);
  if (isRecord(payload) && payload.status !== 'SUCCESS') {
    throw new Error(pickString(payload.error) ?? 'Antigravity usage command failed');
  }
  return payload;
};

const errorDetail = (record: Record<string, unknown>) =>
  `${record.stderr ?? ''} ${record.stdout ?? ''} ${record.message ?? ''}`;

// Only retry when the CLI parser rejected `usage --json`, never on a service failure.
const lacksUsageCommand = (error: unknown) => {
  if (!isRecord(error) || error.killed || error.code === 'ETIMEDOUT' || error.code === 'ENOENT')
    return false;
  const detail = errorDetail(error);
  if (isHeterogeneousAgentAuthRequired('antigravity', detail)) return false;
  return (
    /(?:unknown|unrecognized|unsupported) (?:sub)?command:?\s+['"`]?usage\b/i.test(detail) ||
    /(?:unknown flag|unknown option|flag provided but not defined):?\s+['"`]?-{1,2}json\b/i.test(
      detail,
    )
  );
};

/** Query the installed CLI using its own login; never read or refresh credentials ourselves. */
export const fetchAntigravityQuota = async (
  params: AntigravityQuotaParams = {},
): Promise<AntigravityQuotaSnapshot> => {
  const failure = (errorCode: AntigravityQuotaErrorCode): AntigravityQuotaSnapshot => ({
    error: 'Antigravity quota query failed',
    errorCode,
    groups: [],
    provider: 'antigravity',
    status:
      errorCode === 'auth_required' ||
      errorCode === 'cli_not_found' ||
      errorCode === 'unsupported_client'
        ? 'unavailable'
        : 'error',
    updatedAt: Date.now(),
  });
  try {
    const resolved = await resolveHeteroSpawnCommand('antigravity', params.command);
    const env = getAntigravitySpawnEnv({
      ...process.env,
      ...(resolved.pathEnv ? { PATH: resolved.pathEnv } : {}),
      ...params.env,
    });
    let payload: unknown;
    try {
      payload = await runUsage(resolved.command, ['usage', '--json'], env);
    } catch (error) {
      if (!lacksUsageCommand(error)) throw error;
      payload = await runUsage(
        resolved.command,
        ['-p', '/usage', '--output-format', 'json', '--print-timeout', '15s'],
        env,
      );
    }
    try {
      return {
        error: null,
        groups: parseAntigravityQuota(payload),
        provider: 'antigravity',
        status: 'ok',
        updatedAt: Date.now(),
      };
    } catch {
      return failure('unsupported_client');
    }
  } catch (error) {
    const record = isRecord(error) ? error : {};
    const detail = errorDetail(record);
    return failure(
      record.code === 'ENOENT'
        ? 'cli_not_found'
        : isHeterogeneousAgentAuthRequired('antigravity', detail)
          ? 'auth_required'
          : record.killed || record.code === 'ETIMEDOUT'
            ? 'timeout'
            : 'command_failed',
    );
  }
};
