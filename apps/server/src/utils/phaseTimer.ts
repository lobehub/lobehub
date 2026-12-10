/**
 * Wall-clock durations of named phases, for a log line when a unit of work runs
 * slow. A phase timed twice accumulates.
 */
export interface PhaseTimer {
  /** `name=123ms` pairs in the order the phases first ran. */
  format: () => string;
  /** Milliseconds per phase. */
  readonly phases: Readonly<Record<string, number>>;
  /** Runs `fn` and adds its duration to `name`, also when it throws. */
  time: <T>(name: string, fn: () => Promise<T> | T) => Promise<T>;
  /** Sum of all phases. */
  total: () => number;
}

export const createPhaseTimer = (now: () => number = () => performance.now()): PhaseTimer => {
  // Null prototype: a phase name such as `__proto__` stays an ordinary key.
  const phases: Record<string, number> = Object.create(null);

  return {
    format: () =>
      Object.entries(phases)
        .map(([name, ms]) => `${name}=${ms}ms`)
        .join(' '),
    phases,
    time: async (name, fn) => {
      const startedAt = now();
      try {
        return await fn();
      } finally {
        phases[name] = (phases[name] ?? 0) + Math.round(now() - startedAt);
      }
    },
    total: () => Object.values(phases).reduce((sum, ms) => sum + ms, 0),
  };
};
