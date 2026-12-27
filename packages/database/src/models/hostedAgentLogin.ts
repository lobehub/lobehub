import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';

import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';

import { agentProviderAccountLogins, agentProviderAccounts } from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';
import {
  type QuotaAccountCredentials,
  QuotaAccountStatus,
  QuotaCredentialMode,
} from '../types/agentQuota';
import type { AccountIdentityInput, SafeAccount } from './agentQuota';

/** What `withCredentials` keeps after its callback ran on the locked login. */
export interface HostedLoginUpdate {
  /** Rotated tokens to store. */
  credentials?: QuotaAccountCredentials;
  /** The provider rejected the refresh token: the person has to sign in again. */
  expired?: boolean;
}

export interface HostedLogin {
  account: SafeAccount;
  credentials: QuotaAccountCredentials;
}

/**
 * The subscription login LobeHub keeps for one person and one coding agent, on that person's own
 * `agent_provider_accounts` row. It never belongs to a workspace: a run in any workspace may use
 * the login of the member it runs for, and no other member's.
 *
 * A person holds one login per provider; signing in with another account replaces it.
 */
export class HostedAgentLoginModel {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly provider: string,
  ) {}

  private personal = () =>
    and(
      eq(agentProviderAccounts.userId, this.userId),
      isNull(agentProviderAccounts.workspaceId),
      eq(agentProviderAccounts.provider, this.provider),
    );

  private hosted = () => and(this.personal(), isNotNull(agentProviderAccounts.credentials));

  private encrypt = async (credentials: QuotaAccountCredentials) => ({
    credentials: await (
      await KeyVaultsGateKeeper.initWithEnvKey()
    ).encrypt(JSON.stringify(credentials)),
    tokenExpiresAt: credentials.expiresAt ? new Date(credentials.expiresAt) : null,
  });

  private decrypt = async (encrypted: string): Promise<QuotaAccountCredentials | undefined> => {
    const gateKeeper = await KeyVaultsGateKeeper.initWithEnvKey();
    const { plaintext, wasAuthentic } = await gateKeeper.decrypt(encrypted);
    if (!wasAuthentic) return;
    try {
      return JSON.parse(plaintext) as QuotaAccountCredentials;
    } catch {
      return;
    }
  };

  /** The account signed in here, without its tokens. */
  find = async (): Promise<SafeAccount | undefined> => {
    const [row] = await this.db
      .select()
      .from(agentProviderAccounts)
      .where(this.hosted())
      .orderBy(desc(agentProviderAccounts.updatedAt))
      .limit(1);
    if (!row) return;
    const { credentials: _credentials, ...account } = row;
    return account;
  };

  /**
   * Keep a new login. An account a device already reported keeps its row, history and credential
   * mode; only a row this creates is `managed`.
   */
  save = async (
    identity: AccountIdentityInput & { externalAccountId: string },
    credentials: QuotaAccountCredentials,
  ): Promise<{ account: SafeAccount; replaced: QuotaAccountCredentials[] }> => {
    const encrypted = await this.encrypt(credentials);
    return this.db.transaction(async (tx) => {
      // Row locks only cover logins already here: two first sign-ins at once would both stay.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`hosted-agent-login:${this.userId}:${this.provider}`}))`,
      );
      const replaced = await this.removeAll(tx, identity.externalAccountId);
      const now = new Date();
      const value = {
        ...identity,
        ...encrypted,
        enabled: true,
        lastValidatedAt: now,
        status: QuotaAccountStatus.active,
        updatedAt: now,
      };
      const [row] = await tx
        .insert(agentProviderAccounts)
        .values({
          ...value,
          credentialMode: QuotaCredentialMode.managed,
          provider: this.provider,
          userId: this.userId,
        })
        .onConflictDoUpdate({
          set: value,
          target: [
            agentProviderAccounts.userId,
            agentProviderAccounts.provider,
            agentProviderAccounts.externalAccountId,
          ],
          targetWhere: and(
            isNotNull(agentProviderAccounts.externalAccountId),
            isNull(agentProviderAccounts.workspaceId),
          ),
        })
        .returning();
      const { credentials: _credentials, ...account } = row;
      return { account, replaced };
    });
  };

  /**
   * Run `use` on the login while its row is locked, then store what it returns. A refresh token
   * works once, so two servers refreshing the same login at once would sign the person out.
   */
  withCredentials = async (
    use: (login: HostedLogin) => Promise<HostedLoginUpdate | undefined>,
  ): Promise<HostedLogin | undefined> =>
    this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(agentProviderAccounts)
        .where(this.hosted())
        .orderBy(desc(agentProviderAccounts.updatedAt))
        .limit(1)
        .for('update');
      const credentials = row?.credentials && (await this.decrypt(row.credentials));
      if (!row || !credentials) return;

      const { credentials: _credentials, ...account } = row;
      const update = await use({ account, credentials });
      if (!update?.credentials && !update?.expired) return { account, credentials };

      const now = new Date();
      const patch = {
        ...(update.credentials && (await this.encrypt(update.credentials))),
        ...(update.credentials && { lastValidatedAt: now }),
        status: update.expired ? QuotaAccountStatus.expired : QuotaAccountStatus.active,
      };
      await tx
        .update(agentProviderAccounts)
        .set({ ...patch, updatedAt: now })
        .where(eq(agentProviderAccounts.id, row.id));
      const { credentials: _encrypted, ...safePatch } = patch;
      return {
        account: { ...account, ...safePatch, updatedAt: now },
        credentials: update.credentials ?? credentials,
      };
    });

  /** Forget the login and return the tokens it held, so they can be revoked. */
  remove = async (): Promise<QuotaAccountCredentials[]> =>
    this.db.transaction((tx) => this.removeAll(tx));

  /**
   * An account only this login ever put here goes with it. One a device reported keeps its row,
   * back to being read from that device.
   */
  private removeAll = async (
    tx: Transaction,
    keepExternalAccountId?: string,
  ): Promise<QuotaAccountCredentials[]> => {
    const rows = await tx
      .select({
        credentials: agentProviderAccounts.credentials,
        externalAccountId: agentProviderAccounts.externalAccountId,
        id: agentProviderAccounts.id,
      })
      .from(agentProviderAccounts)
      .where(this.hosted())
      .for('update');

    const removed: QuotaAccountCredentials[] = [];
    for (const row of rows) {
      const credentials = row.credentials && (await this.decrypt(row.credentials));
      if (credentials) removed.push(credentials);
      // The new login overwrites the tokens of this row itself.
      if (keepExternalAccountId && row.externalAccountId === keepExternalAccountId) continue;

      const [login] = await tx
        .select({ id: agentProviderAccountLogins.id })
        .from(agentProviderAccountLogins)
        .where(eq(agentProviderAccountLogins.accountId, row.id))
        .limit(1);
      if (login)
        await tx
          .update(agentProviderAccounts)
          .set({
            credentialMode: QuotaCredentialMode.referenced,
            credentials: null,
            status: QuotaAccountStatus.active,
            tokenExpiresAt: null,
            updatedAt: new Date(),
          })
          .where(eq(agentProviderAccounts.id, row.id));
      else await tx.delete(agentProviderAccounts).where(eq(agentProviderAccounts.id, row.id));
    }
    return removed;
  };
}
