'use client';

import { useSearchParams } from 'react-router';

/** The search param naming the open tab of the Subscription Accounts page. */
export const TAB_PARAM = 'tab';

export const PAGE_TABS = ['accounts', 'capacity', 'pools'] as const;

export type PageTab = (typeof PAGE_TABS)[number];

/** Opens the capacity tab, as the home board's "Manage" button does. */
export const CAPACITY_TAB_SEARCH = `?${TAB_PARAM}=capacity`;

/** The Pools tab of the Subscription Accounts settings page. */
export const POOLS_TAB_PATH = `/settings/subscription-accounts?${TAB_PARAM}=pools`;

/**
 * The open tab of the Subscription Accounts page, kept in the URL so a reload
 * or a shared link opens the same tab. Accounts is the default and leaves the
 * URL clean.
 */
export const usePageTab = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const param = searchParams.get(TAB_PARAM);
  const tab: PageTab = param === 'capacity' || param === 'pools' ? param : 'accounts';

  const setTab = (next: PageTab) => {
    if (next === tab) return;
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next === 'accounts') params.delete(TAB_PARAM);
        else params.set(TAB_PARAM, next);
        return params;
      },
      { replace: true },
    );
  };

  return [tab, setTab] as const;
};

/** What the page body shows. */
export type PageBody = 'loading' | 'loadFailed' | 'empty' | 'filterEmpty' | PageTab;

/**
 * Which body the page renders, and whether the tabs show. The tabs only switch
 * views of accounts that exist: an empty or failed list shows its own state
 * without them, and the accounts and capacity tabs read the same filtered set,
 * so a filter that matches nothing shows one empty state on either. The pools
 * tab ignores the account filters.
 */
export const resolvePageBody = ({
  failed,
  poolsReachable = false,
  settling,
  tab,
  total,
  visible,
}: {
  /** The list read failed. */
  failed: boolean;
  /** Pools exist, or the caller may create one: the Pools tab has something to offer. */
  poolsReachable?: boolean;
  /** The first list read has not settled. */
  settling: boolean;
  tab: PageTab;
  /** Accounts before the filters. */
  total: number;
  /** Accounts the filters leave. */
  visible: number;
}): { body: PageBody; showTabs: boolean } => {
  if (settling) return { body: 'loading', showTabs: false };
  // The pools tab lists pools, not accounts: a pool outlives its last account,
  // and one can be created before any account reports in.
  if (tab === 'pools') return { body: 'pools', showTabs: true };
  // With no accounts the tabs only show to reach Pools: when some exist, or the
  // caller can create one.
  if (total === 0)
    return { body: failed ? 'loadFailed' : 'empty', showTabs: !failed && poolsReachable };
  return { body: visible === 0 ? 'filterEmpty' : tab, showTabs: true };
};
