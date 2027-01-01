import type { ToolRepeatSignal } from '@lobechat/types';

/*
 * The Go engine sends Computer Use calls to the device itself, so it has a copy of this file:
 * `go/internal/agentruntime/devicetool/repeats.go`. Change both, then record again what this
 * one returns with `go/scripts/record-device.mts`.
 */

/**
 * Coarse spatial bucket (px) for pointer-coordinate AUV commands so slight
 * pixel jitter within the same UI target maps to one `actionKey`.
 */
const AUV_COORD_GRID_PX = 32;

const COORDINATE_INPUT_COMMANDS = new Set([
  'input.click',
  'input.clickPoint',
  'input.doubleClickPoint',
  'input.drag',
  'input.dragPoint',
  'input.hoverPoint',
  'input.mouseDown',
  'input.mouseUp',
  'input.movePoint',
  'input.scrollPoint',
]);

const COORD_FLAG_NAMES = new Set(['--from-x', '--from-y', '--to-x', '--to-y', '--x', '--y']);

/**
 * AUV-owned volatile JSON fields that vary per invocation even when the
 * underlying UI outcome is identical. Stripped when building `resultKey`.
 */
const VOLATILE_RESULT_KEYS = new Set([
  'duration_ms',
  'elapsed_ms',
  'finished_at',
  'from_point',
  'point',
  'requested_point',
  'run_id',
  'screen_point',
  'stack_index',
  'started_at',
  'store_root',
  'timestamp',
  'to_point',
]);

const bucketCoord = (raw: string): string => {
  const value = Number(raw);
  return Number.isFinite(value) ? String(Math.floor(value / AUV_COORD_GRID_PX)) : raw;
};

const isNumericToken = (raw: string) => /^-?\d+(?:\.\d+)?$/.test(raw);

/**
 * Builds a stable semantic `actionKey` for coordinate-based AUV input commands
 * by bucketing numeric coordinates to a 32px grid and sorting CLI flags.
 * Returns `undefined` for non-coordinate commands (e.g. captures, help, queries).
 */
export const buildAuvActionKey = (argv: unknown): string | undefined => {
  if (!Array.isArray(argv) || argv.length === 0) return undefined;
  const tokens = argv.filter((item): item is string => typeof item === 'string');
  if (tokens.length === 0) return undefined;

  const startIndex = tokens[0] === 'invoke' ? 1 : 0;
  const command = tokens[startIndex];
  if (!command || !COORDINATE_INPUT_COMMANDS.has(command)) return undefined;
  if (tokens.includes('--help') || tokens.includes('-h')) return undefined;

  const positionals: string[] = [];
  const flags: string[] = [];

  for (let i = startIndex + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.startsWith('--')) {
      const eqIndex = token.indexOf('=');
      if (eqIndex > 0) {
        const name = token.slice(0, eqIndex);
        const value = token.slice(eqIndex + 1);
        flags.push(`${name}=${COORD_FLAG_NAMES.has(name) ? bucketCoord(value) : value}`);
        continue;
      }
      const next = tokens[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags.push(`${token}=${COORD_FLAG_NAMES.has(token) ? bucketCoord(next) : next}`);
        i++;
      } else {
        flags.push(token);
      }
      continue;
    }

    positionals.push(isNumericToken(token) ? bucketCoord(token) : token);
  }

  flags.sort();
  return [command, positionals.join(','), ...flags].filter(Boolean).join('|');
};

const stripVolatile = (value: unknown, isRoot = false): unknown => {
  if (Array.isArray(value)) return value.map((item) => stripVolatile(item));
  if (!value || typeof value !== 'object') return value;

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !(isRoot && key === 'argv') && !VOLATILE_RESULT_KEYS.has(key))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, nested]) => [key, stripVolatile(nested)]);

  return Object.fromEntries(entries);
};

export const buildAuvResultKey = (content: unknown): string | undefined => {
  if (typeof content !== 'string' || !content.trim()) return undefined;
  try {
    const parsed = JSON.parse(content);
    if (!parsed || typeof parsed !== 'object') return undefined;
    return JSON.stringify(stripVolatile(parsed, true));
  } catch {
    return undefined;
  }
};

export const buildAuvRepeatSignal = (
  args: unknown,
  result: { content?: unknown; success: boolean },
): ToolRepeatSignal | undefined => {
  if (!result.success) return undefined;
  const argv = args && typeof args === 'object' ? (args as { argv?: unknown }).argv : undefined;
  const actionKey = buildAuvActionKey(argv);
  if (!actionKey) return undefined;

  const scope = actionKey.split('|', 1)[0];
  const resultKey = buildAuvResultKey(result.content);
  return {
    actionKey,
    hint: 'Repeated pointer actions in the same region returned the same state; capture the screen or inspect the target window before clicking again.',
    ...(resultKey && { resultKey }),
    ...(scope && { scope }),
  };
};

export const withAuvRepeatSignal = <
  T extends { content?: unknown; repeatSignal?: ToolRepeatSignal; success: boolean },
>(
  args: unknown,
  result: T,
): T & { repeatSignal?: ToolRepeatSignal } => {
  const repeatSignal = buildAuvRepeatSignal(args, result);
  return repeatSignal ? { ...result, repeatSignal } : result;
};
