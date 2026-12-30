/**
 * One structured log line per step (`agent.step`), per delivery (`agent.delivery`) and per finished
 * run (`agent.run`), as single-line JSON on stdout.
 *
 * Volume: production sees about 70k `/api/agent/run` deliveries and roughly 100k steps a day, at
 * about 0.5–1 KB a line, i.e. on the order of 100–200 MB of logs a day with every operation
 * logged. `AGENT_RUNTIME_LOG_SAMPLE_RATE` (0–1, default 1) keeps that fraction of operations; the
 * choice hashes the operation id, so a sampled operation logs every one of its steps, deliveries
 * and its summary, and a per-run view stays complete. A step whose own phases took
 * {@link FORCED_STEP_LOG_OWN_MS} or more is logged regardless (`forced: true`), like the
 * `slow step phases` line.
 *
 * The lines carry ids, counts, durations, sizes, provider and model names and tool identifiers;
 * never message content, prompts, tool arguments or results.
 */
import { CURRENT_VERSION } from '@lobechat/const';

import { deploymentId } from '@/server/modules/GoAgentRuntime/deploymentId';

/** Steps whose phases outside `runStep` take this long are logged even when not sampled. */
export const FORCED_STEP_LOG_OWN_MS = 1000;

const parseRate = (value: string | undefined): number => {
  if (value === undefined || value.trim() === '') return 1;
  const rate = Number(value);
  if (!Number.isFinite(rate)) return 1;
  return Math.min(1, Math.max(0, rate));
};

export const getAgentLoopLogSampleRate = () => parseRate(process.env.AGENT_RUNTIME_LOG_SAMPLE_RATE);

/** FNV-1a over the id with murmur3's finaliser for an even spread, mapped to [0, 1). */
export const unitHash = (id: string) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash >>> 0) / 0x1_0000_0000;
};

/** Whether this operation's loop lines are logged at `rate`. */
export const isOperationSampled = (operationId: string, rate = getAgentLoopLogSampleRate()) =>
  rate >= 1 || (rate > 0 && unitHash(operationId) < rate);

const write = (line: Record<string, unknown>) => {
  try {
    console.info(
      JSON.stringify({
        level: 30,
        deployment: deploymentId(),
        engine: 'legacy',
        service: 'lobehub-server',
        version: CURRENT_VERSION,
        ...line,
      }),
    );
  } catch (error) {
    console.error('[agentLoopObservation] failed to write a log line:', (error as Error)?.message);
  }
};

export const emitStepLog = (
  summary: Record<string, unknown> & { operationId: string },
  { ownMs }: { ownMs: number },
) => {
  const rate = getAgentLoopLogSampleRate();
  if (isOperationSampled(summary.operationId, rate)) {
    write(rate < 1 ? { ...summary, sampleRate: rate } : summary);
    return;
  }
  if (ownMs >= FORCED_STEP_LOG_OWN_MS) write({ ...summary, forced: true, sampleRate: rate });
};

/** Delivery and run lines follow the operation's sampling only. */
export const emitOperationLog = (summary: Record<string, unknown> & { operationId: string }) => {
  const rate = getAgentLoopLogSampleRate();
  if (!isOperationSampled(summary.operationId, rate)) return;
  write(rate < 1 ? { ...summary, sampleRate: rate } : summary);
};
