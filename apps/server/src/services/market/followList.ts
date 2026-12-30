/**
 * A user entry in a public followers / following list.
 *
 * The Market follows endpoints may return a fuller account record than the
 * list needs; only these display fields are passed on to the client.
 */
export interface PublicFollowListItem {
  avatarUrl: string | null;
  createdAt?: string;
  displayName: string | null;
  id: number;
  namespace?: string | null;
  userName: string | null;
}

type RawFollowListItem = Record<string, unknown>;

const pickFollowListItem = (item: RawFollowListItem): PublicFollowListItem => {
  const picked: PublicFollowListItem = {
    avatarUrl: (item.avatarUrl as string | null | undefined) ?? null,
    displayName: (item.displayName as string | null | undefined) ?? null,
    id: item.id as number,
    userName: (item.userName as string | null | undefined) ?? null,
  };

  if (item.createdAt !== undefined) picked.createdAt = item.createdAt as string;
  if (item.namespace !== undefined) picked.namespace = item.namespace as string | null;

  return picked;
};

const pickList = (list: unknown): PublicFollowListItem[] | undefined =>
  Array.isArray(list)
    ? list
        .filter((item): item is RawFollowListItem => !!item && typeof item === 'object')
        .map(pickFollowListItem)
    : undefined;

const PAGINATION_KEYS = ['currentPage', 'pageSize', 'totalCount', 'totalPages'] as const;

/**
 * Shape a Market followers / following response for the client: keep the
 * pagination fields and the per-user display fields, drop everything else.
 */
export const toPublicFollowList = (response: unknown) => {
  const source = (response && typeof response === 'object' ? response : {}) as Record<
    string,
    unknown
  >;

  const result: Record<string, unknown> = {};

  for (const key of PAGINATION_KEYS) {
    if (source[key] !== undefined) result[key] = source[key];
  }

  const data = pickList(source.data);
  if (data) result.data = data;

  const items = pickList(source.items);
  if (items) result.items = items;

  return result as {
    currentPage?: number;
    data?: PublicFollowListItem[];
    items?: PublicFollowListItem[];
    pageSize?: number;
    totalCount?: number;
    totalPages?: number;
  };
};
