import { type CredType, type UserCredSummary } from '@lobechat/types';

import { CRED_TYPES } from './credTypes';

export type CredTypeFilterValue = CredType | 'all';

export interface CredFilter {
  /** Matched case-insensitively against the name, key and description. */
  keyword?: string;
  type?: CredTypeFilterValue;
}

export const isCredFilterActive = ({ keyword, type }: CredFilter) =>
  !!keyword?.trim() || (!!type && type !== 'all');

export type SearchableCredFields = Pick<UserCredSummary, 'description' | 'key' | 'name' | 'type'> &
  Partial<Pick<UserCredSummary, 'fileName' | 'oauthUsername'>>;

/** The rows the vault toolbar's search box and type filter leave. */
export const filterCreds = <T extends SearchableCredFields>(
  creds: T[],
  { keyword, type }: CredFilter,
): T[] => {
  const needle = keyword?.trim().toLowerCase();

  return creds.filter((cred) => {
    if (type && type !== 'all' && cred.type !== type) return false;
    if (!needle) return true;

    // Not the key: it is generated and never shown, so matching it would
    // surface rows for text the user cannot see.
    return [cred.name, cred.oauthUsername, cred.fileName, cred.description].some((text) =>
      text?.toLowerCase().includes(needle),
    );
  });
};

export interface CredTypeGroup<T> {
  items: T[];
  type: CredType;
}

/**
 * Row-level secondary text: the OAuth account or uploaded file name, plus
 * the optional description. Type is omitted here because the filter bar
 * (or group header when mixed) already names it.
 */
export const credItemSubtitle = (
  cred: Pick<UserCredSummary, 'description' | 'fileName' | 'oauthUsername'>,
): string => [cred.oauthUsername, cred.fileName, cred.description].filter(Boolean).join(' · ');

const timestampOf = (value?: string): number => {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
};

/**
 * Most recently updated credentials first (falling back to `createdAt`), with
 * higher `id` breaking ties — matching the environments tab instead of
 * ordering by the hidden generated `key`.
 */
export const sortCredsByUpdatedDesc = <
  T extends Partial<Pick<UserCredSummary, 'createdAt' | 'id' | 'updatedAt'>>,
>(
  creds: T[],
): T[] =>
  [...creds].sort((a, b) => {
    const timeDiff =
      timestampOf(b.updatedAt || b.createdAt) - timestampOf(a.updatedAt || a.createdAt);
    if (timeDiff !== 0) return timeDiff;
    return (b.id ?? 0) - (a.id ?? 0);
  });

/**
 * Non-empty credential groups in filter-bar order (`CRED_TYPES`). When all
 * visible rows share a single type (`groups.length <= 1`), callers render a
 * flat list without a redundant section header.
 */
export const groupCredsByType = <T extends Pick<UserCredSummary, 'type'>>(
  creds: T[],
): CredTypeGroup<T>[] =>
  CRED_TYPES.map((type) => ({
    items: creds.filter((cred) => cred.type === type),
    type,
  })).filter((group) => group.items.length > 0);

/**
 * How many rows each type tab would show: the search keyword applies, the
 * selected type does not, so switching tabs never changes the counts.
 */
export const countCredsByType = <T extends SearchableCredFields>(
  creds: T[],
  keyword?: string,
): Record<CredTypeFilterValue, number> => {
  const matched = filterCreds(creds, { keyword });
  const counts = { all: matched.length } as Record<CredTypeFilterValue, number>;
  for (const type of CRED_TYPES) counts[type] = 0;
  for (const cred of matched) counts[cred.type] += 1;
  return counts;
};
