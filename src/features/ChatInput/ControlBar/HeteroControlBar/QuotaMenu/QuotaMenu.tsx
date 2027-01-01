'use client';

import type { HeteroQuotaWindow } from '@lobechat/electron-client-ipc';
import { ActionIcon, Alert, Flexbox, Icon, Popover, Skeleton, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon, GaugeIcon, RefreshCwIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  agentQuotaSelectors,
  getAgentQuotaStoreState,
  useAgentQuotaStore,
} from '@/store/agentQuota';

import { computeQuotaPace, isPaceWarning, pickPaceNote } from './quotaPace';
import QuotaPaceNote from './QuotaPaceNote';
import QuotaWindowRow from './QuotaWindowRow';

const QUOTA_STALE_MS = 60_000;
const QUOTA_RETRY_COOLDOWN_MS = 60_000;

const styles = stylex.create({
  compactItem: { color: 'inherit' },
  // [data-quota-level='low']
  compactItemLow: { color: cssVar.colorWarningText },
  compactItems: { display: 'inline-flex', gap: '4px', alignItems: 'center' },
  compactSeparator: { color: cssVar.colorTextQuaternary },
  emptyState: { paddingBlock: '10px', fontSize: '12px', color: cssVar.colorTextDescription },
  error: {
    padding: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorErrorBorder,
    borderRadius: cssVar.borderRadius,
    fontSize: '12px',
    color: cssVar.colorError,
    backgroundColor: cssVar.colorErrorBg,
    backgroundImage: 'none',
  },
  header: { paddingBlockEnd: '4px' },
  meta: {
    minWidth: 0,
    fontSize: '11px',
    lineHeight: '16px',
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
  },
  metaDot: { flex: 'none', color: cssVar.colorTextQuaternary },
  metaTitle: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' },
  metaUpdated: { flex: 'none' },
  popover: { width: '312px' },
  trigger: {
    cursor: 'pointer',
    display: 'flex',
    flex: 'none',
    gap: '6px',
    alignItems: 'center',
    paddingBlock: '2px',
    paddingInline: '4px',
    borderWidth: '0',
    borderRadius: '4px',
    fontFamily: 'inherit',
    fontStyle: 'inherit',
    fontWeight: 'inherit',
    lineHeight: 'inherit',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    whiteSpace: 'nowrap',
    appearance: 'none',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
    transition: 'all 0.2s',
  },
  // [data-quota-level='low'] — after triggerOpen, as the attribute rule outranked it.
  triggerLow: {
    color: { 'default': cssVar.colorWarningText, ':hover': cssVar.colorWarningText },
  },
  triggerOpen: {
    color: cssVar.colorTextSecondary,
    backgroundColor: { 'default': cssVar.colorFillSecondary, ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
  },
});

const clampPercent = (value: number) => {
  const clamped = Math.min(100, Math.max(0, value));
  const rounded = Math.round(clamped);
  if (clamped > 0 && rounded === 0) return 1;
  if (clamped < 100 && rounded === 100) return 99;
  return rounded;
};
const HIGH_USAGE_THRESHOLD = 85;

const isHighUsage = (usedPercent: number) => usedPercent > HIGH_USAGE_THRESHOLD;

type QuotaSourcePart = Record<string, string | undefined> | string | null | undefined;

const normalizeQuotaSourcePart = (part: QuotaSourcePart) => {
  if (!part || typeof part === 'string') return part ?? null;

  return Object.entries(part).sort(([left], [right]) => left.localeCompare(right));
};

export const createQuotaSourceKey = (...parts: QuotaSourcePart[]) =>
  JSON.stringify(parts.map((part) => normalizeQuotaSourcePart(part)));

export interface QuotaSnapshotBase {
  error: string | null;
  /**
   * The live sample failed (transport / IPC) instead of reporting a state: the
   * panel treats it like an error and keeps the last good snapshot.
   */
  sampleFailed?: boolean;
  status: 'error' | 'ok' | 'unavailable';
  updatedAt: number;
}

export interface QuotaWindowItem {
  /** Windows in the same compact group collapse to their highest usage value. */
  compactGroup?: string;
  /** Optional scope label shown before this window's compact percentage. */
  compactLabel?: string;
  /** Listed in the panel only, not in the compact trigger. */
  hideInCompact?: boolean;
  key: string;
  label: string;
  window: HeteroQuotaWindow | null;
}

export interface CompactQuotaItem {
  key: string;
  label?: string;
  usedPercent: number;
  /** Burning ahead of the clock or nearly used up; defaults to high usage alone. */
  warning?: boolean;
}

export interface QuotaMenuHelpers<S> {
  applyQuota: (quota: S) => void;
  formatDuration: (ms: number) => string | undefined;
  now: number;
}

export interface QuotaBodyHelpers<S> extends QuotaMenuHelpers<S> {
  /** The standard window row (label · bar · used% · reset), for bodies that group windows. */
  renderWindow: (item: QuotaWindowItem) => ReactNode;
}

export interface FetchQuotaOptions<S = unknown> {
  force?: boolean;
  /**
   * Paint an intermediate snapshot (e.g. persisted DB data) immediately while
   * a slower live refresh keeps running; the promise result stays authoritative.
   */
  onInterim?: (quota: S) => void;
  /**
   * Check the live source even when the local staleness gate would skip it
   * (focus / popover revalidation). Unlike `force`, upstream snapshot caches
   * may still answer from their fresh window.
   */
  revalidate?: boolean;
}

interface QuotaMenuProps<S extends QuotaSnapshotBase> {
  /** Keep `renderFooter` on screen in every state, for footers that do not depend on the windows. */
  alwaysRenderFooter?: boolean;
  /**
   * Keep the account (`renderIdentity` / `renderHeaderActions`) on screen when
   * there are no windows to show (an unavailable / failed / empty sample), for
   * accounts whose controls the user needs in exactly those states — e.g.
   * adding or switching an account.
   */
  alwaysRenderHeader?: boolean;
  /**
   * Revalidate on this cadence while the tab is visible, so the badge stays
   * near-live without user interaction. Upstream sampler caches must keep
   * their fresh window below this for each poll to observe new data.
   */
  autoRefreshMs?: number;
  contentWidth?: number;
  createErrorSnapshot: (error: unknown) => S;
  fetchQuota: (options?: FetchQuotaOptions<S>) => Promise<S>;
  /** Non-window providers keep their own native bucket semantics. */
  getCompactItems?: (quota: S) => CompactQuotaItem[];
  /** Localized explanation for `status: 'error'`; falls back to `error`. */
  getErrorText?: (quota: S) => string | undefined;
  /** Localized explanation for a manual refresh error when stale data is preserved. */
  getRefreshErrorText?: (quota: S) => string | undefined;
  /**
   * Localized notice for a snapshot that still renders preserved windows but
   * whose latest live refresh could not run (e.g. the network was blocked).
   */
  getStaleNotice?: (quota: S) => string | undefined;
  /** Localized explanation for `status: 'unavailable'`; falls back to `error`. */
  getUnavailableText?: (quota: S) => string | undefined;
  getWindows: (quota: S) => QuotaWindowItem[];
  /** Extra agent-specific data (beyond windows) that makes the body worth rendering. */
  hasExtraData?: (quota: S) => boolean;
  /**
   * A control at the top-right of the panel, on the title row, in every state —
   * e.g. which account the runs use. The refresh button sits by the "updated"
   * time instead, so this corner is free for it.
   */
  headerAction?: ReactNode;
  /**
   * Pause automatic background polling, focus/visibility revalidation, and
   * popover-open auto-revalidation (e.g. when the target device is confirmed
   * offline). Hydrated cached snapshots still render and manual refresh still works.
   */
  paused?: boolean;
  renderBody?: (quota: S, helpers: QuotaBodyHelpers<S>) => ReactNode;
  renderFooter?: (quota: S, helpers: QuotaMenuHelpers<S>) => ReactNode;
  /** Account entries on the title row, before `headerAction` (e.g. calendar, manage). */
  renderHeaderActions?: (quota: S) => ReactNode;
  /**
   * Who the quota belongs to, in place of the title: it receives the meta line
   * (title · updated · refresh) to place under the account name.
   */
  renderIdentity?: (quota: S, meta: ReactNode) => ReactNode;
  /** Disable the generic fallback when the reader supplies account-scoped failure data. */
  retainLastSnapshotOnError?: boolean;
  /**
   * Stop automatic background polling and auto-revalidation when the current
   * snapshot indicates a permanent capability mismatch (e.g. unsupported client).
   */
  shouldStopPolling?: (quota: S | null) => boolean;
  sourceKey?: string;
  title: string;
  tooltip: string;
}

interface LoadQuotaOptions {
  manual?: boolean;
  revalidate?: boolean;
}

interface PendingQuotaError<S> {
  nextQuota: S;
  options: LoadQuotaOptions;
  requestContext?: string;
  requestId: number;
  requestSourceKey: string;
}

/**
 * Shared quota popover for local CLI agents: gauge trigger with the highest
 * usage percent in each compact group, plus per-window progress bars and
 * reset countdowns. Agent specifics come in through the props.
 */
const QuotaMenu = <S extends QuotaSnapshotBase>({
  autoRefreshMs,
  contentWidth,
  createErrorSnapshot,
  fetchQuota,
  getErrorText,
  getRefreshErrorText,
  getStaleNotice,
  getUnavailableText,
  getWindows,
  getCompactItems,
  headerAction,
  paused = false,
  renderBody,
  hasExtraData,
  renderFooter,
  renderHeaderActions,
  renderIdentity,
  retainLastSnapshotOnError = true,
  shouldStopPolling,
  alwaysRenderHeader,
  alwaysRenderFooter,
  sourceKey = 'default',
  title,
  tooltip,
}: QuotaMenuProps<S>) => {
  const { t, i18n } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  // Each open remounts the window rows so their opening motion plays again.
  const [openCount, setOpenCount] = useState(0);
  const [loading, setLoading] = useState(false);
  // The last snapshot of this source lives in the agentQuota replica: a reload
  // or a remount paints it (with its "updated N ago" line) before the sampler
  // answers, and every applied sample is written back to it.
  const useHydrateQuotaPanel = useAgentQuotaStore((s) => s.useHydrateQuotaPanel);
  const { isHydrated } = useHydrateQuotaPanel(sourceKey);
  const quota = (useAgentQuotaStore(agentQuotaSelectors.panel(sourceKey)) as S | undefined) ?? null;
  const pollingStopped = paused || !!shouldStopPolling?.(quota);
  const [refreshError, setRefreshError] = useState<S | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const lastTransientErrorAtRef = useRef(0);
  const requestIdRef = useRef(0);
  const sourceKeyRef = useRef(sourceKey);
  const isHydratedRef = useRef(isHydrated);
  /** An error sampled before the stored snapshot hydrated, applied once it has. */
  const pendingErrorRef = useRef<PendingQuotaError<S> | null>(null);

  /** What the panel of `key` shows now, read outside render. */
  const readQuota = useCallback(
    (key: string) =>
      (agentQuotaSelectors.panel(key)(getAgentQuotaStoreState()) as S | undefined) ?? null,
    [],
  );

  const hasQuotaDataForSnapshot = useCallback(
    (snapshot: S | null) => {
      if (!snapshot) return false;

      return getWindows(snapshot).some((item) => item.window) || !!hasExtraData?.(snapshot);
    },
    [getWindows, hasExtraData],
  );

  const setQuotaSnapshot = useCallback(
    (nextQuota: S, key: string = sourceKeyRef.current, context?: string) => {
      getAgentQuotaStoreState().setQuotaPanel(key, nextQuota, context);
    },
    [],
  );

  const applyQuota = useCallback(
    (nextQuota: S) => {
      if (sourceKeyRef.current !== sourceKey) return;

      // A completed mutation owns the newest snapshot. Invalidate any older
      // read still in flight so it cannot repaint pre-mutation quota data.
      requestIdRef.current += 1;
      setLoading(false);
      setRefreshError(null);
      setQuotaSnapshot(nextQuota);
    },
    [setQuotaSnapshot, sourceKey],
  );

  const isCurrentRequest = useCallback(
    (requestId: number, requestSourceKey: string) =>
      requestId === requestIdRef.current && requestSourceKey === sourceKeyRef.current,
    [],
  );

  const applyQuotaResult = useCallback(
    (
      nextQuota: S,
      options: LoadQuotaOptions = {},
      requestId = requestIdRef.current,
      requestSourceKey = sourceKeyRef.current,
      requestContext?: string,
    ) => {
      if (!isCurrentRequest(requestId, requestSourceKey)) return;

      if (nextQuota.status === 'error' || nextQuota.sampleFailed) {
        lastTransientErrorAtRef.current = Date.now();

        // Writing the error before the stored snapshot hydrated would make the
        // replica ignore that snapshot and drop its stored row: hold the error
        // until hydration settles, then judge it against what was restored.
        if (!isHydratedRef.current) {
          pendingErrorRef.current = {
            nextQuota,
            options,
            requestId,
            requestContext,
            requestSourceKey,
          };
          return;
        }

        // A failed refresh keeps the last good snapshot on screen (and in storage).
        if (retainLastSnapshotOnError && hasQuotaDataForSnapshot(readQuota(requestSourceKey))) {
          if (options.manual) setRefreshError(nextQuota);
          return;
        }
      } else {
        lastTransientErrorAtRef.current = 0;
      }

      setRefreshError(null);
      setQuotaSnapshot(nextQuota, requestSourceKey, requestContext);
    },
    [
      hasQuotaDataForSnapshot,
      isCurrentRequest,
      readQuota,
      retainLastSnapshotOnError,
      setQuotaSnapshot,
    ],
  );

  const loadQuota = useCallback(
    async (options: LoadQuotaOptions = {}) => {
      const requestSourceKey = sourceKeyRef.current;
      // A sample started under one identity (or before a user-data reset) must
      // not land in another data context's replica.
      const requestContext = getAgentQuotaStoreState().getQuotaContext();
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;

      setRefreshError(null);
      setLoading(true);

      try {
        const nextQuota = await fetchQuota({
          ...(options.manual ? { force: true } : {}),
          ...(options.revalidate ? { revalidate: true } : {}),
          onInterim: (interimQuota) => {
            // Progressive paint: show the fast (persisted) snapshot while the
            // live refresh continues; requestId still guards stale sources.
            if (!isCurrentRequest(requestId, requestSourceKey)) return;
            setQuotaSnapshot(interimQuota, requestSourceKey, requestContext);
          },
        });
        applyQuotaResult(nextQuota, options, requestId, requestSourceKey, requestContext);
      } catch (error) {
        console.error('Failed to fetch agent quota:', error);
        applyQuotaResult(
          createErrorSnapshot(error),
          options,
          requestId,
          requestSourceKey,
          requestContext,
        );
      } finally {
        if (isCurrentRequest(requestId, requestSourceKey)) {
          setLoading(false);
        }
      }
    },
    [applyQuotaResult, createErrorSnapshot, fetchQuota, isCurrentRequest, setQuotaSnapshot],
  );

  useEffect(() => {
    sourceKeyRef.current = sourceKey;
    lastTransientErrorAtRef.current = 0;
    setRefreshError(null);
  }, [sourceKey]);

  useEffect(() => {
    void loadQuota();
  }, [loadQuota, sourceKey]);

  useEffect(() => {
    isHydratedRef.current = isHydrated;
    const pending = pendingErrorRef.current;
    if (!isHydrated || !pending) return;
    pendingErrorRef.current = null;
    applyQuotaResult(
      pending.nextQuota,
      pending.options,
      pending.requestId,
      pending.requestSourceKey,
      pending.requestContext,
    );
  }, [applyQuotaResult, isHydrated]);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), QUOTA_STALE_MS);

    return () => {
      window.clearInterval(interval);
    };
  }, []);

  // Scheduled auto-refresh: quota burns down while the user just watches the
  // agent work, so poll on the configured cadence whenever the tab is visible.
  // Each tick re-checks staleness and the transient-error cooldown, and the
  // sampler-side snapshot cache still coalesces concurrent pollers.
  useEffect(() => {
    if (!autoRefreshMs || pollingStopped) return;

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'hidden' || loading) return;

      const currentTime = Date.now();
      const recentlyFailed =
        lastTransientErrorAtRef.current > 0 &&
        currentTime - lastTransientErrorAtRef.current < QUOTA_RETRY_COOLDOWN_MS;

      if (recentlyFailed) return;
      if (quota && currentTime - quota.updatedAt < autoRefreshMs) return;

      void loadQuota({ revalidate: true });
    }, autoRefreshMs);

    return () => {
      window.clearInterval(interval);
    };
  }, [autoRefreshMs, loadQuota, loading, pollingStopped, quota]);

  // Revalidate when the window regains focus: the user may have burned quota
  // elsewhere (another device, a terminal CLI session) meanwhile. Upstream
  // snapshot caches (90 s fresh window + error cooldown in the sampler host)
  // keep this from hammering the rate-limited live endpoints.
  useEffect(() => {
    if (pollingStopped) return;

    const revalidateOnFocus = () => {
      if (document.visibilityState === 'hidden' || loading) return;

      const currentTime = Date.now();
      const recentlyFailed =
        lastTransientErrorAtRef.current > 0 &&
        currentTime - lastTransientErrorAtRef.current < QUOTA_RETRY_COOLDOWN_MS;

      if (recentlyFailed) return;
      if (quota && currentTime - quota.updatedAt <= QUOTA_STALE_MS) return;

      void loadQuota({ revalidate: true });
    };

    window.addEventListener('focus', revalidateOnFocus);
    document.addEventListener('visibilitychange', revalidateOnFocus);

    return () => {
      window.removeEventListener('focus', revalidateOnFocus);
      document.removeEventListener('visibilitychange', revalidateOnFocus);
    };
  }, [loadQuota, loading, pollingStopped, quota]);

  const formatDuration = useCallback(
    (ms: number) => {
      if (ms <= 0) return;

      const totalMinutes = Math.floor(ms / 60_000);
      const days = Math.floor(totalMinutes / (24 * 60));
      const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
      const minutes = totalMinutes % 60;
      const parts: string[] = [];

      if (days > 0) parts.push(t('heteroAgent.quota.duration.day', { count: days }));
      if (hours > 0) parts.push(t('heteroAgent.quota.duration.hour', { count: hours }));
      if (minutes > 0 && parts.length < 2) {
        parts.push(t('heteroAgent.quota.duration.minute', { count: minutes }));
      }

      return parts.slice(0, 2).join(' ') || undefined;
    },
    [t],
  );

  const formatUpdatedAt = useCallback(
    (updatedAt: number) => {
      const duration = formatDuration(now - updatedAt);

      return duration
        ? t('heteroAgent.quota.updatedAgo', { duration })
        : t('heteroAgent.quota.updatedJustNow');
    },
    [formatDuration, now, t],
  );

  const windows = quota ? getWindows(quota) : [];
  const compactItemsByGroup = new Map<string, CompactQuotaItem>();
  for (const item of windows) {
    // With nothing left to show, the trigger falls back to its icon; the panel lists every window.
    if (!item.window || item.hideInCompact) continue;

    const usedPercent = clampPercent(item.window.usedPercent);
    const compactGroup = item.compactGroup ?? 'default';
    const existing = compactItemsByGroup.get(compactGroup);
    // The label stays as short as before; burning ahead of the clock only colours it.
    const warning = isHighUsage(usedPercent) || isPaceWarning(computeQuotaPace(item.window, now));

    if (!existing || usedPercent > existing.usedPercent) {
      compactItemsByGroup.set(compactGroup, {
        key: compactGroup,
        label: item.compactLabel,
        usedPercent,
        warning: warning || !!existing?.warning,
      });
    } else if (warning) {
      existing.warning = true;
    }
  }
  const compactItems =
    quota && getCompactItems ? getCompactItems(quota) : [...compactItemsByGroup.values()];
  const hasQuotaData = hasQuotaDataForSnapshot(quota);
  const manualRefreshErrorText =
    refreshError && (getRefreshErrorText?.(refreshError) || t('heteroAgent.quota.refreshFailed'));
  const staleSnapshotErrorText =
    quota?.status === 'error' && hasQuotaData
      ? getRefreshErrorText?.(quota) || t('heteroAgent.quota.refreshFailed')
      : undefined;
  const staleNoticeText = quota && hasQuotaData ? getStaleNotice?.(quota) : undefined;
  const refreshErrorText = manualRefreshErrorText || staleSnapshotErrorText || staleNoticeText;
  // An unavailable / error explanation stays readable while a retry runs;
  // swapping it for a skeleton every poll made it look like data was loading.
  const hasStatusMessage = quota?.status === 'unavailable' || quota?.status === 'error';

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (nextOpen) setOpenCount((count) => count + 1);

      if (!nextOpen || loading || pollingStopped) return;
      const currentTime = Date.now();
      const recentlyFailed =
        lastTransientErrorAtRef.current > 0 &&
        currentTime - lastTransientErrorAtRef.current < QUOTA_RETRY_COOLDOWN_MS;

      if ((!quota || currentTime - quota.updatedAt > QUOTA_STALE_MS) && !recentlyFailed) {
        void loadQuota({ revalidate: true });
      }
    },
    [loadQuota, loading, pollingStopped, quota],
  );

  const paceNote = pickPaceNote(windows, now);
  const locale = i18n?.language;

  const formatClock = (ms: number) => {
    const sameDay = new Date(ms).toDateString() === new Date(now).toDateString();
    return new Intl.DateTimeFormat(
      locale,
      sameDay
        ? { hour: 'numeric', minute: '2-digit' }
        : { hour: 'numeric', minute: '2-digit', weekday: 'short' },
    ).format(ms);
  };

  const formatBound = (ms: number, windowMinutes: number) =>
    new Intl.DateTimeFormat(
      locale,
      windowMinutes >= 24 * 60
        ? { day: 'numeric', month: 'short' }
        : { hour: 'numeric', minute: '2-digit' },
    ).format(ms);

  const renderQuotaWindow = ({ key, label, window }: QuotaWindowItem) => {
    if (!window) return null;

    const usedPercent = clampPercent(window.usedPercent);
    const pace = computeQuotaPace(window, now);
    const resetShort = window.resetsAt ? formatDuration(window.resetsAt - now) : undefined;
    // Exhausted reads as "nothing to do until reset" → grey it out, not alarm-orange.
    const warning = usedPercent < 100 && (isHighUsage(usedPercent) || isPaceWarning(pace));

    return (
      <QuotaWindowRow
        key={key}
        label={label}
        pace={pace}
        resetShort={resetShort}
        usedPercent={usedPercent}
        warning={warning}
        bounds={
          pace
            ? [
                formatBound(pace.startsAt, window.windowMinutes),
                formatBound(pace.resetsAt, window.windowMinutes),
              ]
            : undefined
        }
        note={
          paceNote?.key === key ? (
            <QuotaPaceNote
              formatClock={formatClock}
              formatDuration={formatDuration}
              note={paceNote}
              now={now}
            />
          ) : undefined
        }
      />
    );
  };

  // The account stands in for the title once there is something to attribute to it.
  const showAccount =
    !!quota &&
    (hasQuotaData || !!alwaysRenderHeader) &&
    !(loading && !hasQuotaData && !hasStatusMessage);
  const updatedText = quota?.updatedAt ? formatUpdatedAt(quota.updatedAt) : undefined;

  const renderMeta = (withTitle: boolean) => (
    <Flexbox horizontal align={'center'} className={stylex.props(styles.meta).className} gap={4}>
      {withTitle && <span {...stylex.props(styles.metaTitle)}>{title}</span>}
      {withTitle && updatedText && (
        <span aria-hidden {...stylex.props(styles.metaDot)}>
          ·
        </span>
      )}
      {updatedText && <span {...stylex.props(styles.metaUpdated)}>{updatedText}</span>}
      {/* Refresh belongs to the "updated" time it renews, not to the panel corner. */}
      <Tooltip title={t('heteroAgent.quota.refresh')}>
        <ActionIcon
          aria-label={t('heteroAgent.quota.refresh')}
          disabled={loading}
          icon={RefreshCwIcon}
          size={{ blockSize: 18, size: 12 }}
          spin={loading}
          style={{ flex: 'none' }}
          onClick={() => void loadQuota({ manual: true })}
        />
      </Tooltip>
    </Flexbox>
  );

  const content = (
    <Flexbox
      className={stylex.props(styles.popover).className}
      gap={12}
      style={{ width: contentWidth }}
    >
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.header).className}
        gap={8}
      >
        {(showAccount && quota && renderIdentity?.(quota, renderMeta(true))) || (
          <Flexbox flex={1} gap={1} style={{ minWidth: 0 }}>
            <Text strong style={{ fontSize: 13 }}>
              {title}
            </Text>
            {renderMeta(false)}
          </Flexbox>
        )}
        {showAccount && quota && renderHeaderActions?.(quota)}
        {headerAction}
      </Flexbox>

      {loading && !hasQuotaData && !hasStatusMessage ? (
        <Flexbox gap={8}>
          <Skeleton height={18} />
          <Skeleton height={18} />
          <Skeleton height={18} />
        </Flexbox>
      ) : quota?.status === 'unavailable' ? (
        <div {...stylex.props(styles.emptyState)}>
          {getUnavailableText?.(quota) || quota.error || t('heteroAgent.quota.unavailable')}
        </div>
      ) : quota?.status === 'error' && !hasQuotaData ? (
        <div {...stylex.props(styles.error)}>
          {getErrorText?.(quota) || quota.error || t('heteroAgent.quota.unavailable')}
        </div>
      ) : hasQuotaData ? (
        <>
          <Flexbox gap={14} key={openCount}>
            {quota && renderBody
              ? renderBody(quota, {
                  applyQuota,
                  formatDuration,
                  now,
                  renderWindow: renderQuotaWindow,
                })
              : windows.map((item) => renderQuotaWindow(item))}
          </Flexbox>
          {quota && renderFooter?.(quota, { applyQuota, formatDuration, now })}
          {refreshErrorText && (
            // Stale windows stay the subject; the notice only annotates them.
            <Alert
              showIcon
              styles={{ title: { color: cssVar.colorTextSecondary, fontSize: 12 } }}
              title={refreshErrorText}
              type={'warning'}
              variant={'plain'}
            />
          )}
        </>
      ) : (
        <div {...stylex.props(styles.emptyState)}>{t('heteroAgent.quota.noData')}</div>
      )}
      {alwaysRenderFooter &&
        quota &&
        !hasQuotaData &&
        renderFooter?.(quota, { applyQuota, formatDuration, now })}
    </Flexbox>
  );

  const compactLevel = (item: CompactQuotaItem) =>
    (item.warning ?? isHighUsage(item.usedPercent)) ? 'low' : 'normal';
  const triggerQuotaLevel = compactItems.length === 1 ? compactLevel(compactItems[0]) : undefined;

  const trigger = (
    <button
      aria-expanded={open}
      aria-haspopup="dialog"
      aria-label={tooltip}
      data-quota-level={triggerQuotaLevel}
      type="button"
      {...stylex.props(
        styles.trigger,
        open && styles.triggerOpen,
        triggerQuotaLevel === 'low' && styles.triggerLow,
      )}
    >
      <Icon icon={GaugeIcon} />
      {compactItems.length > 0 && (
        <span {...stylex.props(styles.compactItems)}>
          {compactItems.map((item, index) => {
            const itemQuotaLevel = compactItems.length > 1 ? compactLevel(item) : undefined;
            return (
              <span key={item.key}>
                {index > 0 && (
                  <span aria-hidden {...stylex.props(styles.compactSeparator)}>
                    {' · '}
                  </span>
                )}
                <span
                  data-quota-level={itemQuotaLevel}
                  {...stylex.props(
                    styles.compactItem,
                    itemQuotaLevel === 'low' && styles.compactItemLow,
                  )}
                >
                  {item.label && `${item.label} `}
                  {item.usedPercent >= 100 && !item.label
                    ? t('heteroAgent.quota.exhausted')
                    : t('heteroAgent.quota.used', { percent: item.usedPercent })}
                </span>
              </span>
            );
          })}
        </span>
      )}
      <Icon icon={ChevronDownIcon} />
    </button>
  );

  return (
    <Popover
      content={content}
      open={open}
      placement="topRight"
      trigger="click"
      onOpenChange={handleOpenChange}
    >
      <div>{open ? trigger : <Tooltip title={tooltip}>{trigger}</Tooltip>}</div>
    </Popover>
  );
};

export default QuotaMenu;
