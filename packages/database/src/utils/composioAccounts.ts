import type { ComposioAccountRecord, ComposioConnectorMetadata } from '@lobechat/types';
import type { SQL, SQLWrapper } from 'drizzle-orm';
import { sql } from 'drizzle-orm';

/**
 * Id of the account of a connection made before connectors held several. It
 * carries the connector's id: a conversation's selection must not fit another
 * connector of the same app, which can take the place of the one it was made
 * on between two calls (an agent's own connection removed, say).
 */
export const defaultComposioLinkId = (connectorId: string): string => `lnk_${connectorId}`;
const DEFAULT_COMPOSIO_ACCOUNT_NAME = 'Default';

/** One account of a Composio connector, whichever field of the row stores it. */
export interface ComposioAccount extends ComposioAccountRecord {
  /** The Composio user entity the account runs as. */
  ownerUserId: string;
}

interface ComposioRow {
  createdAt: Date;
  id: string;
  metadata?: { composio?: ComposioConnectorMetadata } | null;
  userId: string;
}

const firstAccount = (
  composio: ComposioConnectorMetadata,
  row: Pick<ComposioRow, 'createdAt' | 'id'>,
): ComposioAccountRecord => ({
  authConfigId: composio.authConfigId,
  connectedAccountId: composio.connectedAccountId,
  createdAt: composio.createdAt ?? row.createdAt.getTime(),
  linkedByUserId: composio.linkedByUserId,
  linkId: composio.linkId ?? defaultComposioLinkId(row.id),
  name: composio.name ?? DEFAULT_COMPOSIO_ACCOUNT_NAME,
  status: composio.status,
});

/** The accounts of a connector row, the one older readers know first. */
export const readComposioAccounts = (
  row: Pick<ComposioRow, 'createdAt' | 'id' | 'metadata'>,
): ComposioAccountRecord[] => {
  const composio = row.metadata?.composio;
  if (!composio) return [];
  return [
    ...(composio.connectedAccountId ? [firstAccount(composio, row)] : []),
    ...(composio.accounts ?? []),
  ];
};

/** The ids at Composio of the accounts a block holds. */
export const listComposioAccountIds = (
  composio: ComposioConnectorMetadata | null | undefined,
): string[] =>
  [
    composio?.connectedAccountId,
    ...(composio?.accounts ?? []).map((a) => a.connectedAccountId),
  ].filter((id): id is string => !!id);

/** The accounts of a connector row, with the Composio entity each runs as. */
export const listComposioAccounts = (row: ComposioRow): ComposioAccount[] =>
  readComposioAccounts(row).map((account) => ({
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
): boolean => listComposioAccountIds(composio).includes(connectedAccountId);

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
 * stored on `row`: it updates the account it names, or takes the place of the
 * one it replaces, and keeps every other account with its id and name.
 *
 * `replaces` is the account the writer read and means, when it knows. Once that
 * one was removed, nothing is written (undefined): the account stored in its
 * place is another one. Without it, a sign-in never finished is replaced, else
 * the first account.
 */
export const mergeComposioConnection = (
  row: Pick<ComposioRow, 'createdAt' | 'id' | 'metadata'>,
  next: ComposioConnectorMetadata,
  replaces?: string,
): ComposioConnectorMetadata | undefined => {
  const stored = row.metadata?.composio;
  if (!stored) return next;
  // Only a stored block names the account's own id: this one is a copy read
  // from the row earlier, and what the row holds now is newer.
  if (next.linkId) return stored;
  // Every sign-in gets an account id of its own, so one that is settled never
  // waits for it again: this copy was read before the sign-in finished.
  const settled = readComposioAccounts(row).find(
    (account) => account.connectedAccountId === next.connectedAccountId,
  );
  if (next.status === 'PENDING' && settled && settled.status !== 'PENDING') return stored;
  if (
    replaces &&
    !holdsComposioAccount(stored, replaces) &&
    !holdsComposioAccount(stored, next.connectedAccountId)
  )
    return undefined;

  if (!stored.accounts?.length) {
    const { createdAt, linkId, name } = stored;
    return {
      ...next,
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(linkId === undefined ? {} : { linkId }),
      ...(name === undefined ? {} : { name }),
    };
  }

  const accounts = readComposioAccounts(row);
  const target =
    accounts.find((account) => account.connectedAccountId === next.connectedAccountId) ??
    accounts.find((account) => account.connectedAccountId === replaces) ??
    accounts.find((account) => account.status === 'PENDING') ??
    accounts[0];
  const { authConfigId, connectedAccountId, linkedByUserId, redirectUrl, status } = next;
  return writeComposioAccounts(
    // The link to finish signing in is the written account's, if it comes first
    { ...stored, connectedAccountId, redirectUrl },
    accounts.map((account) =>
      account === target
        ? { ...account, authConfigId, connectedAccountId, linkedByUserId, status }
        : account,
    ),
  );
};
