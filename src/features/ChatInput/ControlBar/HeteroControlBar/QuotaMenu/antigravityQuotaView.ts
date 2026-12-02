import type { HeteroQuotaWindow } from '@lobechat/electron-client-ipc';
import type {
  AntigravityQuotaBucket,
  AntigravityQuotaGroup,
} from '@lobechat/heterogeneous-agents/quota';

const WINDOW_MINUTES: Record<string, number> = { '5h': 300, 'weekly': 10_080 };

/**
 * One native bucket as a shared quota window, so Antigravity reads like Claude Code and Codex.
 *
 * agy states a bucket fully refreshes at `reset_time`, so a bucket whose reset has passed renders
 * as refilled instead of replaying its last remaining fraction (same as Claude/Codex windows that
 * rolled over). A bucket with quota left never rounds down to "exhausted".
 */
export const toAntigravityWindow = (
  bucket: AntigravityQuotaBucket,
  now: number,
): HeteroQuotaWindow | null => {
  if (bucket.disabled || bucket.remainingFraction === null) return null;
  const rolledOver = bucket.resetsAt !== null && bucket.resetsAt <= now;
  const leftPercent = rolledOver ? 100 : bucket.remainingFraction * 100;

  return {
    resetsAt: rolledOver ? null : bucket.resetsAt,
    usedPercent: 100 - (leftPercent > 0 ? Math.max(leftPercent, 1) : 0),
    windowMinutes: (bucket.window && WINDOW_MINUTES[bucket.window]) || 0,
  };
};

/** Short group name for the trigger badge: `Gemini 69% · Claude/GPT 100%`. */
export const antigravityGroupLabel = (group: AntigravityQuotaGroup) => {
  if (group.buckets.some((bucket) => bucket.id.startsWith('gemini-'))) return 'Gemini';
  if (group.buckets.some((bucket) => bucket.id.startsWith('3p-'))) return 'Claude/GPT';
  return group.name.replace(/\s+models?$/i, '');
};
