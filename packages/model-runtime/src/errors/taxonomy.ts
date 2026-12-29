/**
 * Error classification taxonomy.
 *
 * The taxonomy is orthogonal to the `AgentRuntimeErrorType` code. A code says
 * *what* the error is; the taxonomy says *how to react to it*.
 *
 * Four dimensions:
 *
 * - `category` — semantic bucket for dashboard slicing.
 * - `severity` — log level / alerting hint.
 * - `attribution` — who owns the fix:
 *     - `user`    — user changes their key / prompt / model / subscription and it works.
 *     - `provider`— upstream provider's problem; neither user nor lobehub can fix it directly.
 *     - `harness` — our (lobehub / model-runtime / agent-gateway) bug or shortcoming.
 *     - `system`  — infra / network / OS layer.
 * - `countAsFailure` — whether this error should be counted toward operational
 *   failure metrics. User-side errors are generally false (they're expected).
 */
export type ErrorCategory =
  | 'auth' // credentials, account, permission
  | 'quota' // balance, billing, plan limits
  | 'capacity' // rate-limit, overload, no-channel
  | 'request' // input format, context-window, capability
  | 'safety' // content moderation
  | 'network' // timeout, connection
  | 'stream' // streaming-protocol-level failures
  | 'provider' // generic provider biz error (catch-all)
  | 'config'; // user misconfiguration

export type ErrorSeverity = 'info' | 'warning' | 'error' | 'critical';

export type ErrorAttribution = 'user' | 'provider' | 'harness' | 'system';

/**
 * Mapping of category → leading digit of the `numericId`.
 *
 * The 4-digit `numericId` is structured:
 *
 *   digit 1    — category bucket (this map; 1 = auth … 9 = config)
 *   digits 2-4 — sequence within the category, counted per series
 *
 * The prefix names the series: `E` for the open-source runtime, `C` for codes only
 * LobeHub Cloud emits (`cloudOnly`). Each counts on its own, so `E2002` and `C2002`
 * are different quota errors and the digits alone do not name one.
 *
 * The `numericId` is **append-only**: once published, a (code, id) pair never
 * changes, even if the string `code` is later renamed. This is the contract
 * that lets `E1001` show up in support tickets / docs / external SDKs as a
 * stable reference.
 */
export const CATEGORY_NUMERIC_PREFIX: Record<ErrorCategory, number> = {
  auth: 1,
  quota: 2,
  capacity: 3,
  request: 4,
  safety: 5,
  network: 6,
  stream: 7,
  provider: 8,
  config: 9,
};
