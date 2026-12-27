/**
 * QStash endpoint override shared by every client that creates, advances or cancels a run.
 *
 * Use when:
 * - `QSTASH_URL` points at a regional endpoint or a local `qstash dev` server
 * - A run is triggered by one client and advanced by another
 *
 * Expects:
 * - `QSTASH_URL` is the only env var that selects the QStash endpoint
 *
 * Returns:
 * - `{ baseUrl }` when configured, `{}` otherwise so the SDK default applies
 *
 * NOTICE: the SDK reads `baseUrl`; a `url` key on the client config is silently ignored. Clients
 * that disagree leave the run stuck at `RUN_STARTED` with only the `init` step done. See #16636
 * and #15497.
 *
 * This sits in its own module rather than `@/libs/qstash` on purpose: call sites that build
 * workflow clients are usually unit-tested with a partial `vi.mock('@/libs/qstash')`, and a
 * zero-dependency constant keeps those mocks from having to enumerate it.
 */
export const qstashEndpoint = process.env.QSTASH_URL
  ? { baseUrl: process.env.QSTASH_URL }
  : {};
