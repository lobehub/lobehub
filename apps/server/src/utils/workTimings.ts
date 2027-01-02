import { AsyncLocalStorage } from 'node:async_hooks';

/** Shorter parts only make the line of a log longer. */
const SHORTEST_PART_MS = 5;

export interface WorkPart {
  /** Of all its calls together. Those can overlap, and a part can be inside another one. */
  ms: number;
  n: number;
}

export interface WorkTimings {
  /** From the beginning to the end. */
  ms: number;
  /** The longest first. */
  parts: Record<string, WorkPart>;
}

const recorder = new AsyncLocalStorage<Map<string, WorkPart>>();

/**
 * Runs `work` and tells what its parts took, whether it succeeds or not. A part
 * is what `timePart` runs meanwhile, wherever that is, so that code which others
 * use as well needs no parameter for it.
 */
export async function recordTimings<T>(
  work: () => Promise<T>,
  done: (timings: WorkTimings, result?: T) => void,
): Promise<T> {
  const parts = new Map<string, WorkPart>();
  const startedAt = performance.now();
  let result: T | undefined;
  try {
    result = await recorder.run(parts, work);
    return result;
  } finally {
    done(
      {
        ms: Math.round(performance.now() - startedAt),
        parts: Object.fromEntries(
          [...parts]
            .map(([name, { ms, n }]) => [name, { ms: Math.round(ms), n }] as const)
            .filter(([, { ms }]) => ms >= SHORTEST_PART_MS)
            .sort(([, a], [, b]) => b.ms - a.ms),
        ),
      },
      result,
    );
  }
}

/** Runs `work` as it is, and adds its time to `name` when somebody records. */
export function timePart<T>(name: string, work: () => T): T {
  const parts = recorder.getStore();
  if (!parts) return work();
  const startedAt = performance.now();
  const end = () => {
    const part = parts.get(name) ?? { ms: 0, n: 0 };
    parts.set(name, { ms: part.ms + performance.now() - startedAt, n: part.n + 1 });
  };
  let result: T;
  try {
    result = work();
  } catch (error) {
    end();
    throw error;
  }
  // Not for whatever has a `then`: that of a query would run it once more.
  if (result instanceof Promise) result.then(end, end);
  else end();
  return result;
}

/** The same functions, each a part under its own name. What is missing stays missing. */
export function timeFunctions<T extends object>(source: T): T {
  if (!recorder.getStore()) return source;
  return Object.fromEntries(
    Object.entries(source).map(([name, value]) => [
      name,
      typeof value === 'function'
        ? (...args: unknown[]) => timePart(name, () => value.apply(source, args))
        : value,
    ]),
  ) as T;
}
