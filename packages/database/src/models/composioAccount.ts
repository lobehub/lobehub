import type {
  ComposioAccountRecord,
  ComposioConnectorMetadata,
  ConnectorLinkProfile,
  LobeChatPluginApi,
} from '@lobechat/types';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { ConnectorStatus, userConnectors, userInstalledPlugins } from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';
import { readComposioAccounts, writeComposioAccounts } from '../utils/composioAccounts';
import { idGenerator } from '../utils/idGenerator';
import { normalizeWorkspaceId } from '../utils/workspace';
import {
  allocateLinkName,
  type ConnectorLinkAuthorizationResult,
  ConnectorLinkNameTakenError,
  ConnectorLinkNotFoundError,
  type ConnectorLinkTarget,
  deriveLinkDisplayName,
} from './connectorLink';
import { connectorAccessScope } from './connectorScope';

export interface ComposioAccountAuthorization {
  authConfigId: string;
  authorizerId: string;
  connectedAccountId: string;
  profile?: ConnectorLinkProfile | null;
  target: ConnectorLinkTarget;
}

/** The row status an account list stands for: working while any account is. */
export const toComposioConnectorStatus = (accounts: { status: string }[]) => {
  if (accounts.some((account) => account.status === 'ACTIVE')) return ConnectorStatus.connected;
  return accounts.some((account) => account.status === 'FAILED')
    ? ConnectorStatus.error
    : ConnectorStatus.disconnected;
};

/** What the projection shows of an account list. */
const stateOf = (accounts: ComposioAccountRecord[]) =>
  JSON.stringify(accounts.map(({ connectedAccountId, status }) => [connectedAccountId, status]));

/**
 * The accounts of Composio connectors, kept in the row's `metadata.composio`.
 *
 * Every change locks the connector row, re-reads its accounts and writes them
 * back in one transaction, so two accounts connected at once both stay. The
 * same transaction moves the legacy plugin projection along when they change:
 * clients list the app from it.
 */
export class ComposioAccountModel {
  constructor(
    private db: LobeChatDatabase,
    private userId: string,
    private workspaceId?: string,
  ) {}

  private inReach = (tx: Transaction, connectorId: string) =>
    and(
      eq(userConnectors.id, connectorId),
      connectorAccessScope(tx, { userId: this.userId, workspaceId: this.workspaceId }),
    );

  /**
   * `change` returns the accounts to store, or none to leave the row as it is.
   * An empty list is refused: a connection without accounts is removed whole,
   * by its caller.
   */
  private mutate = <T>(
    connectorId: string,
    change: (accounts: ComposioAccountRecord[]) => {
      accounts?: ComposioAccountRecord[];
      result: T;
    },
  ): Promise<T> =>
    this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(userConnectors)
        .where(this.inReach(tx, connectorId))
        .for('update');
      const composio = row?.metadata?.composio;
      if (!row || !composio) throw new ConnectorLinkNotFoundError('Composio connection not found');

      const before = readComposioAccounts(row);
      const { accounts, result } = change(before);
      if (!accounts) return result;
      if (accounts.length === 0)
        throw new Error('A Composio connection keeps at least one account');

      const next = writeComposioAccounts(composio, accounts);
      await tx
        .update(userConnectors)
        .set({
          metadata: { ...row.metadata, composio: next },
          status: toComposioConnectorStatus(accounts),
          updatedAt: new Date(),
        })
        .where(eq(userConnectors.id, row.id));

      // A projection may also show an account that is not the first: a sign-in
      // started by a write that knows one account per connection.
      if (!row.agentId && stateOf(accounts) !== stateOf(before))
        await this.moveProjection(
          tx,
          row.identifier,
          before.map((account) => account.connectedAccountId),
          { ...next, linkedByUserId: next.linkedByUserId ?? row.userId },
        );
      return result;
    });

  /** Point the projection rows of this connection at its current first account. */
  private moveProjection = async (
    tx: Transaction,
    identifier: string,
    previousAccountIds: string[],
    {
      appSlug,
      authConfigId,
      connectedAccountId,
      linkedByUserId,
      status,
    }: ComposioConnectorMetadata,
  ) => {
    if (previousAccountIds.length === 0) return;
    const composio = JSON.stringify({
      appSlug,
      authConfigId,
      connectedAccountId,
      linkedByUserId,
      status,
    });
    await tx
      .update(userInstalledPlugins)
      .set({
        customParams: sql`jsonb_set(${userInstalledPlugins.customParams}, '{composio}', ${composio}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(this.projectionOf(identifier, previousAccountIds));
  };

  /** The legacy plugin rows that show one of these accounts of an app. */
  private projectionOf = (identifier: string, accountIds: string[]) => {
    const workspaceId = normalizeWorkspaceId(this.workspaceId);
    return and(
      eq(userInstalledPlugins.identifier, identifier),
      workspaceId
        ? eq(userInstalledPlugins.workspaceId, workspaceId)
        : and(
            eq(userInstalledPlugins.userId, this.userId),
            isNull(userInstalledPlugins.workspaceId),
          ),
      inArray(
        sql`${userInstalledPlugins.customParams} -> 'composio' ->> 'connectedAccountId'`,
        accountIds,
      ),
    );
  };

  /**
   * Store one finished authorization. Finishing the same one twice (the
   * callback and the window asking for the result) stores it once. Composio
   * reports no identity that tells two accounts apart for certain, so signing
   * in to a connected account again adds a second entry. Returns the account
   * the authorization replaced, for the caller to remove at Composio.
   */
  applyAuthorization = (
    connectorId: string,
    { target, ...params }: ComposioAccountAuthorization,
  ): Promise<ConnectorLinkAuthorizationResult & { replacedAccountId?: string }> =>
    this.mutate<ConnectorLinkAuthorizationResult & { replacedAccountId?: string }>(
      connectorId,
      (accounts) => {
        const outcome = target.kind === 'new' ? 'created' : 'reauthorized';
        const stored = accounts.find(
          (account) => account.connectedAccountId === params.connectedAccountId,
        );
        if (stored) return { result: { linkId: stored.linkId, outcome } };

        const values = {
          authConfigId: params.authConfigId,
          connectedAccountId: params.connectedAccountId,
          linkedByUserId: params.authorizerId,
          status: 'ACTIVE',
        };
        if (target.kind === 'existing') {
          const current = accounts.find((account) => account.linkId === target.linkId);
          if (!current) throw new ConnectorLinkNotFoundError('Connector account no longer exists');
          return {
            accounts: accounts.map((account) =>
              account === current ? { ...current, ...values } : account,
            ),
            result: {
              linkId: current.linkId,
              outcome,
              replacedAccountId: current.connectedAccountId,
            },
          };
        }

        const created: ComposioAccountRecord = {
          ...values,
          createdAt: Date.now(),
          linkId: idGenerator('connectorLinks'),
          name: allocateLinkName(
            accounts.map((account) => account.name),
            deriveLinkDisplayName(params.profile),
          ),
        };
        return {
          accounts: [...accounts, created],
          result: { linkId: created.linkId, outcome },
        };
      },
    );

  has = (connectorId: string, linkId: string): Promise<boolean> =>
    this.mutate(connectorId, (accounts) => ({
      result: accounts.some((account) => account.linkId === linkId),
    }));

  rename = (connectorId: string, linkId: string, name: string): Promise<void> =>
    this.mutate(connectorId, (accounts) => {
      if (!accounts.some((account) => account.linkId === linkId))
        throw new ConnectorLinkNotFoundError('Connector account not found');
      if (accounts.some((account) => account.linkId !== linkId && account.name === name))
        throw new ConnectorLinkNameTakenError('An account with this name already exists');
      return {
        accounts: accounts.map((account) =>
          account.linkId === linkId ? { ...account, name } : account,
        ),
        result: undefined,
      };
    });

  /**
   * Remove one of several accounts. `last` when it is the only one: nothing is
   * changed then, as the connection goes with it ({@link deleteWithAccounts}).
   */
  remove = (
    connectorId: string,
    connectedAccountId: string,
  ): Promise<'last' | 'missing' | 'removed'> =>
    this.mutate<'last' | 'missing' | 'removed'>(connectorId, (accounts) => {
      const remaining = accounts.filter(
        (account) => account.connectedAccountId !== connectedAccountId,
      );
      if (remaining.length === accounts.length) return { result: 'missing' };
      if (remaining.length === 0) return { result: 'last' };
      return { accounts: remaining, result: 'removed' };
    });

  /**
   * Delete the connector together with its accounts, while `accountIds` are all
   * it holds. When it holds another one by now (one connected meanwhile),
   * nothing is deleted and the accounts it holds are returned.
   *
   * The accounts' projection goes in the same transaction, except of those
   * another row runs (`sharedAccountIds`): one left without its connector reads
   * as a legacy connection, which the whole workspace may run.
   */
  deleteWithAccounts = (
    connectorId: string,
    accountIds: string[],
    { sharedAccountIds = [] }: { sharedAccountIds?: string[] } = {},
  ): Promise<{ accountIds: string[]; deleted: boolean }> =>
    this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(userConnectors)
        .where(this.inReach(tx, connectorId))
        .for('update');
      if (!row) return { accountIds: [], deleted: true };

      const held = readComposioAccounts(row).map((account) => account.connectedAccountId);
      if (held.some((id) => !accountIds.includes(id))) return { accountIds: held, deleted: false };

      const own = held.filter((id) => !sharedAccountIds.includes(id));
      if (!row.agentId && own.length > 0)
        await tx.delete(userInstalledPlugins).where(this.projectionOf(row.identifier, own));
      await tx.delete(userConnectors).where(eq(userConnectors.id, row.id));
      return { accountIds: held, deleted: true };
    });

  /** List the tools of a connection in its projection, which clients read them from. */
  projectTools = (connectorId: string, api: LobeChatPluginApi[]): Promise<void> =>
    this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(userConnectors)
        .where(this.inReach(tx, connectorId))
        .for('update');
      const held = row
        ? readComposioAccounts(row).map((account) => account.connectedAccountId)
        : [];
      if (!row || row.agentId || held.length === 0) return;
      await tx
        .update(userInstalledPlugins)
        .set({
          manifest: sql`jsonb_set(${userInstalledPlugins.manifest}, '{api}', ${JSON.stringify(api)}::jsonb)`,
          updatedAt: new Date(),
        })
        .where(this.projectionOf(row.identifier, held));
    });

  /** Mark one account as gone at Composio; the others keep the connection working. */
  markUnavailable = (connectorId: string, connectedAccountId: string): Promise<boolean> =>
    this.mutate<boolean>(connectorId, (accounts) =>
      accounts.some((account) => account.connectedAccountId === connectedAccountId)
        ? {
            accounts: accounts.map((account) =>
              account.connectedAccountId === connectedAccountId
                ? { ...account, status: 'FAILED' }
                : account,
            ),
            result: true,
          }
        : { result: false },
    ).catch((error) => {
      if (error instanceof ConnectorLinkNotFoundError) return false;
      throw error;
    });
}
