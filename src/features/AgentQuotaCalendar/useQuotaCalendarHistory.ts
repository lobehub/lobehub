import type { QuotaLimitReading } from '@lobechat/heterogeneous-agents/quota';
import { useMemo } from 'react';

import { cacheScope } from '@/libs/replica';
import { useClientDataSWR } from '@/libs/swr';
import { agentQuotaService, type QuotaReadAccessScope } from '@/services/agentQuota';
import { agentQuotaSelectors, type QuotaWindowRow, useAgentQuotaStore } from '@/store/agentQuota';
import { QUOTA_HISTORY_DAYS, QUOTA_HISTORY_WINDOW_LIMIT } from '@/store/agentQuota/projection';

import { selectProviderQuotaAccount, type UsageTurn } from './quotaCalendarModel';

const EMPTY_READINGS: QuotaLimitReading[] = [];
const EMPTY_TURNS: UsageTurn[] = [];
const EMPTY_WINDOW_ROWS: QuotaWindowRow[] = [];

export interface QuotaCalendarHistory {
  /** The server (or a failed first read) says the provider has no such account. */
  accountUnavailable: boolean;
  /** Nothing to draw yet: no account resolved, or no history the server has settled. */
  loading: boolean;
  readings: QuotaLimitReading[];
  turns: UsageTurn[];
  windowRows: QuotaWindowRow[];
}

type QuotaCalendarProvider = 'claude-code' | 'codex' | 'kimi-code';

/**
 * The calendar's account and 90-day history, read from the agentQuota
 * replicas: a reopen (or a reload) paints the last-seen history at once and
 * revalidates it in the background. When the account is not in `listAccounts`
 * (e.g. a teammate's private account backing a shared device or agent), falls
 * back to read-only resolution authorized by `scope` (`deviceId` / `agentId`).
 */
export const useQuotaCalendarHistory = (
  provider: QuotaCalendarProvider,
  externalAccountId?: string,
  scope?: QuotaReadAccessScope,
): QuotaCalendarHistory => {
  const replicaScope = cacheScope.use();
  const [useFetchQuotaAccounts, useFetchQuotaHistory] = useAgentQuotaStore((s) => [
    s.useFetchQuotaAccounts,
    s.useFetchQuotaHistory,
  ]);
  const { error: accountsError } = useFetchQuotaAccounts();
  const accounts = useAgentQuotaStore(agentQuotaSelectors.accounts);
  const accountsConfirmed = useAgentQuotaStore(
    agentQuotaSelectors.isAccountsConfirmed(replicaScope),
  );
  const account = useMemo(
    () =>
      accounts ? selectProviderQuotaAccount(accounts, provider, externalAccountId) : undefined,
    [accounts, externalAccountId, provider],
  );
  const { error: historyError } = useFetchQuotaHistory(account?.id);
  const history = useAgentQuotaStore(agentQuotaSelectors.history(account?.id));
  const historyConfirmed = useAgentQuotaStore(
    agentQuotaSelectors.isHistoryConfirmed(replicaScope, account?.id),
  );

  const hasReadScope = !!(scope?.agentId || scope?.deviceId);
  const shouldResolveFallback = !account && (accountsConfirmed || !!accountsError) && hasReadScope;

  const {
    data: fallbackAccount,
    error: fallbackAccountError,
    isLoading: fallbackAccountLoading,
  } = useClientDataSWR(
    shouldResolveFallback
      ? [
          'agentQuota/readableAccount',
          provider,
          externalAccountId ?? null,
          scope?.agentId ?? null,
          scope?.deviceId ?? null,
        ]
      : null,
    () =>
      agentQuotaService.resolveReadableAccount({
        agentId: scope?.agentId,
        deviceId: scope?.deviceId,
        externalAccountId,
        provider,
      }),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const fallbackAccountId = !account ? fallbackAccount?.id : undefined;
  const { data: fallbackHistory, isLoading: fallbackHistoryLoading } = useClientDataSWR(
    fallbackAccountId
      ? [
          'agentQuota/readableHistory',
          fallbackAccountId,
          scope?.agentId ?? null,
          scope?.deviceId ?? null,
        ]
      : null,
    async () => {
      const [windows, snapshots, usageTurns] = await Promise.allSettled([
        agentQuotaService.getWindows(fallbackAccountId!, QUOTA_HISTORY_WINDOW_LIMIT, scope),
        agentQuotaService.listSnapshots(fallbackAccountId!, QUOTA_HISTORY_DAYS, scope),
        agentQuotaService.listUsageTurns(fallbackAccountId!, QUOTA_HISTORY_DAYS, scope),
      ]);
      if ([windows, snapshots, usageTurns].every((result) => result.status === 'rejected')) {
        throw (windows as PromiseRejectedResult).reason;
      }
      return {
        snapshots: snapshots.status === 'fulfilled' ? snapshots.value : EMPTY_READINGS,
        usageTurns: usageTurns.status === 'fulfilled' ? usageTurns.value : EMPTY_TURNS,
        windows: windows.status === 'fulfilled' ? windows.value : EMPTY_WINDOW_ROWS,
      };
    },
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  if (fallbackAccountId) {
    const readings =
      (fallbackHistory?.snapshots as QuotaLimitReading[] | undefined) ?? EMPTY_READINGS;
    const turns = fallbackHistory?.usageTurns ?? EMPTY_TURNS;
    const windowRows = fallbackHistory?.windows ?? EMPTY_WINDOW_ROWS;
    return {
      accountUnavailable: false,
      loading: fallbackHistoryLoading && !fallbackHistory,
      readings,
      turns,
      windowRows,
    };
  }

  // A hydrated account list may predate the account, so "no account" waits for
  // the server (or a failed first read, which the old fetch also showed as none).
  const fallbackSettledMissing =
    shouldResolveFallback &&
    !fallbackAccountLoading &&
    (fallbackAccount === null || !!fallbackAccountError);
  const accountUnavailable = hasReadScope
    ? fallbackSettledMissing
    : !account && (accountsConfirmed || !!accountsError);
  const readings = (history?.snapshots as QuotaLimitReading[] | undefined) ?? EMPTY_READINGS;
  const turns = (history?.usageTurns as UsageTurn[] | undefined) ?? EMPTY_TURNS;
  const windowRows = history?.windows ?? EMPTY_WINDOW_ROWS;
  const hasHistoryData = readings.length > 0 || windowRows.length > 0;
  // An empty local copy is not an answer yet: keep the skeleton until the
  // server (or a failure) settles it.
  const loading =
    !accountUnavailable &&
    (fallbackAccountLoading || !account || (!hasHistoryData && !historyConfirmed && !historyError));

  return { accountUnavailable, loading, readings, turns, windowRows };
};
