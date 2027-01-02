import { isDesktop } from '@lobechat/const';
import type { ClaudeCodeQuotaSnapshot } from '@lobechat/electron-client-ipc';

import { agentQuotaService } from '@/services/agentQuota';
import { heterogeneousAgentService } from '@/services/electron/heterogeneousAgent';
import { fetchClaudeCodeQuotaSnapshot } from '@/services/heteroAgentQuota';
import { getAgentQuotaStoreState } from '@/store/agentQuota';
import { getElectronStoreState } from '@/store/electron';

import type { FetchQuotaOptions } from './QuotaMenu';
import {
  buildClaudePanelSnapshot,
  hasRenderableWindow,
  isQuotaStale,
  newestCapturedAt,
  type QuotaAccountRow,
  type QuotaReadingRow,
} from './quotaViewModel';

/**
 * Hit the live Anthropic usage API when the newest persisted reading is this
 * stale, and auto-refresh on the same cadence so the badge stays near-live.
 * The sampler-side snapshot cache (90 s fresh window in the desktop main
 * process / device host) is what actually protects the rate-limited usage
 * endpoint.
 */
export const CLAUDE_QUOTA_REFRESH_MS = 2 * 60 * 1000;

/**
 * Persisted windows merged with a live sample that came back unavailable keep
 * the live reason, so the panel can say why the windows stopped refreshing.
 */
export type ClaudeCodePanelSnapshot = ClaudeCodeQuotaSnapshot & {
  refreshUnavailableReason?: ClaudeCodeQuotaSnapshot['reason'];
  sampleFailed?: boolean;
};

const unavailableSnapshot = (
  reason?: ClaudeCodeQuotaSnapshot['reason'],
): ClaudeCodeQuotaSnapshot => ({
  error: null,
  provider: 'claude-code',
  reason,
  scopedWeekly: null,
  session: null,
  status: 'unavailable',
  updatedAt: Date.now(),
  weekly: null,
});

/**
 * Env that samples the local login a pinned account runs on: its profile, the
 * default login, or `null` when this desktop has no login for it (sampling
 * the default login then would paint another account's quota under its name).
 * An agent env that picks its own profile already wins over routing.
 */
const resolvePinnedSampleEnv = async (
  externalAccountId: string | null | undefined,
  env: Record<string, string> | undefined,
): Promise<Record<string, string> | undefined | null> => {
  if (!isDesktop || !externalAccountId || env?.CLAUDE_CONFIG_DIR) return env;
  const resolution = await heterogeneousAgentService
    .resolveClaudeCodeAccount(externalAccountId)
    .catch(() => null);
  if (resolution?.kind === 'profile') return { ...env, CLAUDE_CONFIG_DIR: resolution.configDir };
  if (resolution?.kind === 'missing') return null;
  return env;
};

export interface ClaudeCodeQuotaReaderParams {
  agentId?: string;
  deviceId?: string;
  env?: Record<string, string>;
  rpcEnabled: boolean;
  trustedDeviceAccounts: Map<string, string>;
}

/**
 * DB-first Claude Code quota reader: renders persisted windows first via
 * `onInterim`, then refreshes + ingests from the live Anthropic usage API when
 * stale, revalidating, or forced. When targeting a remote device whose sampled
 * account is not visible in `listAccounts` (e.g. a teammate's private workspace
 * account), leaves the persisted account unresolved so the device's live
 * snapshot renders on its own instead of falling back to another account.
 */
export const createClaudeCodeQuotaReader =
  ({ agentId, deviceId, env, rpcEnabled, trustedDeviceAccounts }: ClaudeCodeQuotaReaderParams) =>
  async (
    options?: FetchQuotaOptions<ClaudeCodePanelSnapshot>,
  ): Promise<ClaudeCodePanelSnapshot> => {
    const force = !!options?.force;
    const quotaStore = getAgentQuotaStoreState();

    // 1) Resolve the account to display — pinned for this agent on this
    // desktop (its own pick, else the agent-wide pin), else the first.
    const localDeviceId =
      isDesktop && !deviceId && agentId
        ? await getElectronStoreState().resolveGatewayDeviceId()
        : undefined;
    const [initialAccounts, bindings, deviceAccount] = await Promise.all([
      quotaStore.readQuotaAccounts().catch(() => []),
      agentId ? quotaStore.readQuotaBindings(agentId).catch(() => []) : [],
      agentId && localDeviceId
        ? quotaStore.readQuotaDeviceAccount(agentId, localDeviceId).catch(() => null)
        : null,
    ]);
    let accounts = initialAccounts;
    let claude = accounts.filter((a) => a.provider === 'claude-code');
    // A pick whose account has since left the agent's rotation no longer
    // routes runs (as at spawn), so it is not what this panel shows either.
    const devicePickId = bindings.some(
      (b) => b.accountId === deviceAccount?.accountId && b.enabled && b.role !== 'disabled',
    )
      ? deviceAccount?.accountId
      : undefined;
    const pinnedId = devicePickId ?? bindings.find((b) => b.role === 'pinned')?.accountId;
    const trustedExternalAccountId = deviceId ? trustedDeviceAccounts.get(deviceId) : undefined;
    let account = deviceId
      ? trustedExternalAccountId
        ? claude.find((a) => a.externalAccountId === trustedExternalAccountId)
        : undefined
      : (claude.find((a) => a.id === pinnedId) ?? claude[0]);
    let readings = account ? await quotaStore.readQuotaReadings(account.id).catch(() => []) : [];

    // 2) Throttled live refresh + ingest. Paint the persisted windows before
    // awaiting the live fetch so the panel never blocks on it. When targeting
    // a confirmed-offline remote device, skip automatic live RPC so DB-persisted
    // quota still renders without firing guaranteed-to-fail gateway RPCs.
    let live: ClaudeCodeQuotaSnapshot | null = null;
    let liveFailed = false;
    const allowLiveFetch = !deviceId || rpcEnabled || force;
    if (
      allowLiveFetch &&
      (force ||
        options?.revalidate ||
        (deviceId && !trustedExternalAccountId) ||
        isQuotaStale(account?.updatedAt, Date.now(), CLAUDE_QUOTA_REFRESH_MS))
    ) {
      if (account && readings.length > 0) {
        const interim = buildClaudePanelSnapshot(account, readings, null);
        if (hasRenderableWindow(interim)) options?.onInterim?.(interim);
      }
      // Auto mode may route a run to any local login, and it balances on
      // their readings: keep every local login sampled, not just this one.
      // Never awaited — the panel must not wait on the other logins.
      if (isDesktop && !deviceId) void quotaStore.refreshClaudeLocalAccounts().catch(() => {});
      // A local pin runs on that account's own login: sample that login, not
      // the default one, or the panel would show another account's quota.
      const sampleEnv =
        !deviceId && pinnedId && account?.id === pinnedId
          ? await resolvePinnedSampleEnv(account.externalAccountId, env)
          : env;
      live =
        sampleEnv === null
          ? null
          : await fetchClaudeCodeQuotaSnapshot({ deviceId, env: sampleEnv, force }).catch(() => {
              liveFailed = true;
              return null;
            });

      const externalAccountId = live?.identity?.externalAccountId;
      if (live?.status === 'ok' && externalAccountId && live.readings?.length) {
        if (deviceId) trustedDeviceAccounts.set(deviceId, externalAccountId);

        // A revalidation inside the main-process cache's fresh window gets the
        // readings we already persisted echoed back (same capturedAt).
        // Snapshots are append-only, so re-ingesting an echo would duplicate
        // history rows and rerun calibration without new evidence — skip it.
        const liveCapturedAt = live.readings.reduce((max, r) => Math.max(max, r.capturedAt), 0);
        const matchingAccount = claude.find(
          (candidate) => candidate.externalAccountId === externalAccountId,
        );
        const matchingReadings = matchingAccount
          ? await quotaStore.readQuotaReadings(matchingAccount.id).catch(() => [])
          : [];
        const isCachedEcho =
          !!matchingAccount && liveCapturedAt <= newestCapturedAt(matchingReadings);

        if (!isCachedEcho) {
          await agentQuotaService
            .ingestClaudeSnapshot({ deviceId, identity: live.identity!, readings: live.readings })
            .catch(() => {});
          accounts = await quotaStore.readQuotaAccounts({ fresh: true }).catch(() => accounts);
          claude = accounts.filter((a) => a.provider === 'claude-code');
          // Match only the account this live sample actually belongs to: if
          // the sampled login is another member's private workspace account
          // (or ingest failed), leave `account` empty so the live snapshot
          // renders on its own instead of painting another account's quota.
          account = claude.find((a) => a.externalAccountId === externalAccountId);
          readings = account
            ? await quotaStore.readQuotaReadings(account.id, { fresh: true }).catch(() => readings)
            : [];
        } else {
          account = matchingAccount;
          readings = matchingReadings;
        }
      }
    }

    // 3) The persisted view survives a failed live fetch, and an attributable
    // live sample fills what it has no reading for (an ingest that failed, a
    // limit this account has no history for) — merged per limit, newest
    // reading wins. With no account resolved at all there is nothing to
    // attribute the sample to, so the live snapshot stands on its own.
    //
    // When targeting a remote device whose login is another member's private
    // workspace account (`listAccounts` omits it) and the live sample cannot
    // provide windows (offline, failed, rate-limited or unavailable), fall back
    // to read-only server history authorized by device/agent access.
    let panelAccount: QuotaAccountRow | undefined = account;
    let panelReadings: QuotaReadingRow[] = readings;
    if (
      deviceId &&
      !panelAccount &&
      (!allowLiveFetch || liveFailed || !live || live.status !== 'ok') &&
      typeof agentQuotaService.resolveReadableAccount === 'function'
    ) {
      const readScope = { agentId, deviceId };
      const readable = await agentQuotaService
        .resolveReadableAccount({
          ...readScope,
          externalAccountId: trustedExternalAccountId,
          provider: 'claude-code',
        })
        .catch(() => null);
      if (readable) {
        panelAccount = readable;
        panelReadings = await agentQuotaService
          .getLatestReadings(readable.id, readScope)
          .catch(() => []);
      }
    }

    const merged = panelAccount
      ? buildClaudePanelSnapshot(panelAccount, panelReadings, live)
      : null;
    if (merged && hasRenderableWindow(merged)) {
      return live?.status === 'unavailable' && live.reason
        ? { ...merged, refreshUnavailableReason: live.reason }
        : merged;
    }
    // A failed or offline-skipped live fetch with nothing to show still reads
    // as "unavailable", but flagged, so the panel keeps the last snapshot it
    // already shows (including a persisted snapshot hydrating from storage).
    if (!live && (liveFailed || !allowLiveFetch)) {
      return { ...unavailableSnapshot(), sampleFailed: true };
    }
    return live ?? merged ?? unavailableSnapshot();
  };
