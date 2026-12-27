import type { ComposioAccountRecord, ComposioConnectorMetadata } from '@lobechat/types';
import type { SQL, SQLWrapper } from 'drizzle-orm';
import { sql } from 'drizzle-orm';

/**
 * Id of the account of a connection made before connectors held several. Ids
 * are unique within a connector only, so every such connector can use it.
 */
export const DEFAULT_COMPOSIO_LINK_ID = 'lnk_default';
const DEFAULT_COMPOSIO_ACCOUNT_NAME = 'Default';

/** One account of a Composio connector, whichever field of the row stores it. */
export interface ComposioAccount extends ComposioAccountRecord {
  /** The Composio user entity the account runs as. */
  ownerUserId: string;
}

interface ComposioRow {
  createdAt: Date;
  metadata?: { composio?: ComposioConnectorMetadata } | null;
  userId: string;
}

const firstAccount = (
  composio: ComposioConnectorMetadata,
  createdAt: number,
): ComposioAccountRecord => ({
  authConfigId: composio.authConfigId,
  connectedAccountId: composio.connectedAccountId,
  createdAt: composio.createdAt ?? createdAt,
  linkedByUserId: composio.linkedByUserId,
  linkId: composio.linkId ?? DEFAULT_COMPOSIO_LINK_ID,
  name: composio.name ?? DEFAULT_COMPOSIO_ACCOUNT_NAME,
  status: composio.status,
});

/** The accounts a Composio block holds, the one older readers know first. */
export const readComposioAccounts = (
  composio: ComposioConnectorMetadata | null | undefined,
  createdAt = 0,
): ComposioAccountRecord[] => {
  if (!composio) return [];
  return [
    ...(composio.connectedAccountId ? [firstAccount(composio, createdAt)] : []),
    ...(composio.accounts ?? []),
  ];
};

/** The accounts of a connector row, with the Composio entity each runs as. */
export const listComposioAccounts = (row: ComposioRow): ComposioAccount[] =>
  readComposioAccounts(row.metadata?.composio, row.createdAt.getTime()).map((account) => ({
    ...account,
    // Rows written before the linker was recorded ran as their creator
    ownerUserId: account.linkedByUserId ?? row.userId,
  }));

/**
 * The accounts a run can pick from and the user manages, oldest first. A
 * failed one stays listed: leaving it out would let a call that means it run
 * on another account.
 */
export const listSelectableComposioAccounts = (row: ComposioRow): ComposioAccount[] =>
  listComposioAccounts(row)
    .filter((account) => account.status === 'ACTIVE' || account.status === 'FAILED')
    .sort((a, b) => a.createdAt - b.createdAt);

export const holdsComposioAccount = (
  composio: ComposioConnectorMetadata | null | undefined,
  connectedAccountId: string,
): boolean =>
  readComposioAccounts(composio).some(
    (account) => account.connectedAccountId === connectedAccountId,
  );

/** {@link holdsComposioAccount} in SQL, for a `user_connectors.metadata` column. */
export const holdsComposioAccountSQL = (
  metadata: SQLWrapper,
  connectedAccountId: SQLWrapper,
): SQL => sql`(
  ${metadata} -> 'composio' ->> 'connectedAccountId' = ${connectedAccountId}
  OR ${metadata} -> 'composio' -> 'accounts'
    @> jsonb_build_array(jsonb_build_object('connectedAccountId', ${connectedAccountId}))
)`;

/**
 * Put `accounts` (at least one) back into a Composio block. The first active
 * one goes into the block's own fields: everything that decides whether the
 * app is connected reads those, so one broken account never takes a working
 * one down with it.
 */
export const writeComposioAccounts = (
  composio: ComposioConnectorMetadata,
  accounts: ComposioAccountRecord[],
): ComposioConnectorMetadata => {
  const first = accounts.find((account) => account.status === 'ACTIVE') ?? accounts[0];
  const rest = accounts.filter((account) => account !== first);
  const isSameAccount = composio.connectedAccountId === first.connectedAccountId;
  return {
    appSlug: composio.appSlug,
    ...first,
    // A pending link belongs to the account it was made for
    ...(isSameAccount && composio.redirectUrl ? { redirectUrl: composio.redirectUrl } : {}),
    ...(rest.length > 0 ? { accounts: rest } : {}),
  };
};

/**
 * What a write of one connection (`next`, which knows a single account) leaves
 * stored: it updates the account it names, or replaces the first one, and
 * keeps every other account with its id and name.
 */
export const mergeComposioConnection = (
  stored: ComposioConnectorMetadata | null | undefined,
  next: ComposioConnectorMetadata,
): ComposioConnectorMetadata => {
  if (!stored) return next;
  // Only a stored block names the account's own id: this one is a copy read
  // from the row earlier, and what the row holds now is newer.
  if (next.linkId) return stored;

  const target = stored.accounts?.find(
    (account) => account.connectedAccountId === next.connectedAccountId,
  );
  if (target) {
    const { authConfigId, linkedByUserId, status } = next;
    return writeComposioAccounts(
      stored,
      readComposioAccounts(stored).map((account) =>
        account.linkId === target.linkId
          ? { ...account, authConfigId, linkedByUserId, status }
          : account,
      ),
    );
  }

  const { accounts, createdAt, linkId, name } = stored;
  return {
    ...next,
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(linkId === undefined ? {} : { linkId }),
    ...(name === undefined ? {} : { name }),
    ...(accounts?.length ? { accounts } : {}),
  };
};
