/**
 * Explicit `dedupingInterval` tiers for SWR/replica hooks whose mounts repeat
 * across navigation (especially routes kept alive under React 19 `<Activity>`).
 *
 * `useClientDataSWR` keeps a `0ms` default because SWR shares `FETCH[key]`
 * between mount revalidations and `refreshInterval` polls. Pick a tier per
 * resource instead of raising the global default.
 *
 * Local mutations that call `revalidate()` / `mutate()` bypass SWR's deduping
 * window, so a longer tier only suppresses redundant background refetches on
 * route return — it does not delay local write feedback.
 */
export const SYNC_DEDUPE_MS = {
  /** Active workflow lists that update often (topics, tasks): 30 seconds. */
  activeWorkflow: 30_000,
  /** Low-frequency navigation & directory lists (projects, agents, favorites, labels, docs): 5 minutes. */
  lowFrequencyNav: 5 * 60_000,
  /** Rarely changing catalog / metadata (models, skill update checks): 10 minutes. */
  staticMetadata: 10 * 60_000,
} as const;
