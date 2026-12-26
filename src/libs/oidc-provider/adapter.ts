import { type LobeChatDatabase } from '@lobechat/database';
import {
  oidcAccessTokens,
  oidcAuthorizationCodes,
  oidcClients,
  oidcDeviceCodes,
  oidcGrants,
  oidcInteractions,
  oidcRefreshTokens,
  oidcSessions,
} from '@lobechat/database/schemas';
import debug from 'debug';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';

import { stampClientLastUsed } from './clientLastUsed';
import { rememberGrantIssuer, withGrantIssuer } from './grantIssuer';
import {
  CLIENT_OWNER_USER_METADATA,
  CLIENT_OWNER_WORKSPACE_METADATA,
  CLIENT_PENDING_APPROVAL_METADATA,
} from './openPlatform';

// Create adapter logging namespace
const log = debug('lobe-oidc:adapter');

/**
 * Grace period for consumed RefreshToken (in seconds)
 *
 * When rotateRefreshToken is enabled, the old refresh token is consumed
 * when a new one is issued. However, if the client fails to receive/save
 * the new token (network issues, crashes), the old token becomes unusable.
 *
 * This grace period allows the consumed refresh token to be reused within
 * a short window, giving clients a chance to retry the refresh operation.
 *
 * Default: 180 seconds (3 minutes)
 */
const REFRESH_TOKEN_GRACE_PERIOD_SECONDS = 180;

/**
 * Logs never carry a whole id. The id of an access token, refresh token or authorization code is
 * the bearer value itself, a session's id is its cookie, an interaction's uid is in its URL, so a
 * prefix is all a log line gets: enough to correlate lines, too little to replay. Short ids get
 * half their length, so none is ever printed whole.
 */
const ID_PREFIX_LENGTH = 6;

const idPrefix = (id: unknown): string => {
  if (typeof id !== 'string' || !id) return '-';
  return `${id.slice(0, Math.min(ID_PREFIX_LENGTH, Math.floor(id.length / 2)))}…`;
};

/**
 * The only thing a log may say about why a database call failed. The failure carries the
 * statement's parameters — drizzle puts them in its message, Postgres puts the failing row in
 * `detail` — and those parameters are the payload: a session's xsrf `state.secret`, tokens,
 * client secrets, cookies' session ids. So what leaves this module is the SQLSTATE or driver code
 * found on the error or its causes, or the error's class when there is none.
 */
const errorCode = (error: unknown): string => {
  let current: unknown = error;
  for (let depth = 0; current && typeof current === 'object' && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code;
    if ((typeof code === 'string' && code) || typeof code === 'number') return String(code);
    current = (current as { cause?: unknown }).cause;
  }
  return error instanceof Error ? error.name : typeof error;
};

/**
 * What the adapter throws in place of a database error. oidc-provider logs whatever reaches it
 * (`server_error`, Koa's default handler, the route's catch, which also echoes the message in
 * the response body), so the original error — and the payload in its parameters — must not
 * travel past the adapter, not even as `cause`.
 */
class OIDCAdapterError extends Error {
  readonly code: string;
  readonly model: string;
  readonly operation: string;

  constructor(model: string, operation: string, id: unknown, code: string) {
    super(`OIDC adapter ${operation} failed (model=${model} id=${idPrefix(id)} code=${code})`);
    this.name = 'OIDCAdapterError';
    this.code = code;
    this.model = model;
    this.operation = operation;
  }
}

/** Logs a failed adapter call without its payload, and returns the error safe to rethrow. */
const reportFailure = (model: string, operation: string, id: unknown, error: unknown) => {
  const failure = new OIDCAdapterError(model, operation, id, errorCode(error));
  console.error(`[OIDC Adapter] ${failure.message}`);
  return failure;
};

/**
 * Client secrets of user-created OAuth apps are stored encrypted (see
 * `OidcClientModel`), but oidc-provider compares them in plaintext at the token
 * endpoint, so they are decrypted on the way out.
 *
 * A secret that fails to decrypt is dropped rather than passed through: handing
 * over ciphertext would make it the thing clients have to present. Dropping it
 * fails the request as `invalid_client`, which is the honest outcome.
 */
/**
 * Keeps the write side symmetric with `decryptClientSecret`: whatever this
 * adapter stores, it must be able to read back. Encryption failures throw
 * rather than fall back to plaintext, because a secret written in the clear
 * would read back as an undecryptable one and silently break the client.
 */
const encryptClientSecret = async (plaintext?: string | null) => {
  if (!plaintext) return plaintext;

  const gateKeeper = await KeyVaultsGateKeeper.initWithEnvKey();
  return gateKeeper.encrypt(plaintext);
};

const decryptClientSecret = async (clientId: string, stored: string | null) => {
  if (!stored) return stored;

  try {
    const gateKeeper = await KeyVaultsGateKeeper.initWithEnvKey();
    const { plaintext, wasAuthentic } = await gateKeeper.decrypt(stored);

    if (!wasAuthentic) {
      log('[Client] Failed to decrypt the client secret of %s', clientId);
      return null;
    }

    return plaintext;
  } catch (error) {
    log('[Client] Error while decrypting the client secret of %s: %s', clientId, errorCode(error));
    return null;
  }
};

class OIDCAdapter {
  private db: LobeChatDatabase;
  private name: string;

  constructor(name: string, db: LobeChatDatabase) {
    log('[%s] Constructor called with name: %s', name, name);

    this.name = name;
    this.db = db;
  }

  /**
   * Get the corresponding database table based on model name
   */
  private getTable() {
    log('Getting table for model: %s', this.name);
    switch (this.name) {
      case 'AccessToken': {
        return oidcAccessTokens;
      }
      case 'AuthorizationCode': {
        return oidcAuthorizationCodes;
      }
      case 'RefreshToken': {
        return oidcRefreshTokens;
      }
      case 'DeviceCode': {
        return oidcDeviceCodes;
      }
      case 'ClientCredentials': {
        return oidcAccessTokens;
      } // Use the same table
      case 'Client': {
        return oidcClients;
      }
      case 'InitialAccessToken': {
        return oidcAccessTokens;
      } // Use the same table
      case 'RegistrationAccessToken': {
        return oidcAccessTokens;
      } // Use the same table
      case 'Interaction': {
        return oidcInteractions;
      }
      case 'ReplayDetection': {
        log('ReplayDetection - no persistent storage needed');
        return null;
      } // No persistent storage needed
      case 'PushedAuthorizationRequest': {
        return oidcAuthorizationCodes;
      } // Use the same table
      case 'Grant': {
        return oidcGrants;
      }
      case 'Session': {
        return oidcSessions;
      }
      default: {
        const error = `Unsupported model: ${this.name}`;
        log('ERROR: %s', error);
        throw new Error(error);
      }
    }
  }

  /**
   * Create or update model instance
   */
  async upsert(id: string, payload: any, expiresIn: number): Promise<void> {
    log('[%s] upsert called - id: %s, expiresIn: %s', this.name, idPrefix(id), `${expiresIn}s`);

    const table = this.getTable();
    if (!table) {
      log('[%s] upsert - No table for model, returning early', this.name);
      return;
    }

    if (this.name === 'Client') {
      // oidc-provider only writes clients through dynamic registration; apps
      // created on the settings page are inserted by `OidcClientModel`.
      log('[Client] Inserting dynamically registered client');
      const ownerUserId = payload[CLIENT_OWNER_USER_METADATA];
      if (!ownerUserId) {
        // The owner policy runs on every registration; a client without an
        // owner could never be managed, disabled or attributed.
        throw new Error('Dynamically registered client has no owner');
      }

      try {
        const clientSecret = await encryptClientSecret(payload.client_secret);

        await this.db.insert(table).values({
          applicationType: payload.application_type,
          clientSecret,
          clientUri: payload.client_uri,
          enabled: !payload[CLIENT_PENDING_APPROVAL_METADATA],
          grants: payload.grant_types || [],
          id,
          isFirstParty: false,
          logoUri: payload.logo_uri,
          name: payload.client_name || id,
          policyUri: payload.policy_uri,
          redirectUris: payload.redirect_uris || [],
          responseTypes: payload.response_types || [],
          scopes: payload.scope ? String(payload.scope).split(' ') : [],
          tokenEndpointAuthMethod: payload.token_endpoint_auth_method,
          tosUri: payload.tos_uri,
          userId: ownerUserId,
          workspaceId: payload[CLIENT_OWNER_WORKSPACE_METADATA] || null,
        } as any);
        log('[Client] Successfully inserted client: %s', id);
      } catch (error) {
        throw reportFailure('Client', 'upsert', id, error);
      }
      return;
    }

    // For other models, save complete data and metadata
    const expiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000) : undefined;
    log('[%s] expiresAt set to: %s', this.name, expiresAt ? expiresAt.toISOString() : 'undefined');

    const record: Record<string, any> = {
      data: payload,
      expiresAt,
      id,
    };

    // Add specific fields
    if (payload.accountId) {
      record.userId = payload.accountId;
      log('[%s] Setting userId: %s', this.name, payload.accountId);
    } else {
      try {
        const { getUserAuth } = await import('@lobechat/utils/server');
        try {
          const { userId } = await getUserAuth();
          if (userId) {
            // For DeviceCode, only set record.userId (DB column) without modifying payload.
            // oidc-provider uses payload.accountId to track authorization state:
            // it's unset during inFlight stage and set only after consent completes.
            // Injecting accountId into payload would cause the token endpoint to
            // mistake an in-flight code as fully authorized.
            if (this.name !== 'DeviceCode') {
              payload.accountId = userId;
            }
            record.userId = userId;
            log('[%s] Setting userId from auth context: %s', this.name, userId);
          }
        } catch (authError) {
          log('[%s] Error getting userId from auth context: %s', this.name, errorCode(authError));
          // If getting userId fails, continue processing without throwing error
        }
      } catch (importError) {
        log('[%s] Error importing auth module: %s', this.name, errorCode(importError));
        // If importing module fails, continue processing without throwing error
      }
    }

    if (payload.clientId) {
      record.clientId = payload.clientId;
      log('[%s] Setting clientId: %s', this.name, payload.clientId);
    }

    if (payload.grantId) {
      record.grantId = payload.grantId;
      log('[%s] Setting grantId: %s', this.name, payload.grantId);
    }

    if (this.name === 'DeviceCode' && payload.userCode) {
      record.userCode = payload.userCode;
      log('[DeviceCode] Setting userCode');
    }

    try {
      // A grant records the issuer it was created under, and keeps it when updated.
      if (this.name === 'Grant') record.data = withGrantIssuer(payload, await this.findData(id));
      const data = record.data;

      log('[%s] Executing upsert DB operation', this.name);

      await this.db
        .insert(table)
        .values(record as any)
        .onConflictDoUpdate({
          set: {
            data,
            expiresAt,
            ...(payload.accountId ? { userId: payload.accountId } : {}),
            ...(payload.clientId ? { clientId: payload.clientId } : {}),
            ...(payload.grantId ? { grantId: payload.grantId } : {}),
            ...(this.name === 'DeviceCode' && payload.userCode
              ? { userCode: payload.userCode }
              : {}),
          } as any,
          target: (table as any).id,
        });
      log('[%s] Successfully upserted record: %s', this.name, idPrefix(id));

      // Only opaque access tokens reach the adapter; JWT ones (the API audience
      // default) are stamped from the provider's `access_token.issued` event.
      if (this.name === 'AccessToken' || this.name === 'DeviceCode') {
        stampClientLastUsed(this.db, payload.clientId);
      }
    } catch (error) {
      throw reportFailure(this.name, 'upsert', id, error);
    }
  }

  /** The stored data of a row, whatever its state (expired or consumed rows included). */
  private async findData(id: string): Promise<Record<string, unknown> | undefined> {
    const table = this.getTable() as any;
    const [row] = await this.db
      .select({ data: table.data })
      .from(table)
      .where(eq(table.id, id))
      .limit(1);
    return row?.data as Record<string, unknown> | undefined;
  }

  /**
   * Find model instance
   */
  async find(id: string): Promise<any> {
    log('[%s] find called - id: %s', this.name, idPrefix(id));

    const table = this.getTable();
    if (!table) {
      log('[%s] find - No table for model, returning undefined', this.name);
      return undefined;
    }

    try {
      log('[%s] Executing find DB query', this.name);
      const result = await this.db
        .select()
        .from(table)
        .where(eq((table as any).id, id))
        .limit(1);

      if (!result || result.length === 0) {
        log('[%s] No record found for id: %s', this.name, idPrefix(id));
        return undefined;
      }

      const model = result[0] as any;

      // Special handling for client model
      if (this.name === 'Client') {
        if (model.enabled === false) {
          log('[Client] Client %s is disabled, treating as not found', id);
          return undefined;
        }
        // A web app's secret is issued on demand, not at creation. Until the owner
        // generates one, a secret-authenticated client cannot authenticate, so it
        // is as unusable as a disabled one — and passing it on would make
        // oidc-provider reject the metadata as a server error.
        if (model.tokenEndpointAuthMethod?.startsWith('client_secret') && !model.clientSecret) {
          log('[Client] Client %s has no secret issued yet, treating as not found', id);
          return undefined;
        }
        log('[Client] Converting client record to expected format');
        const clientMetadata: Record<string, any> = {
          application_type: model.applicationType,
          client_id: model.id,
          client_name: model.name,
          client_secret: await decryptClientSecret(model.id, model.clientSecret),
          client_uri: model.clientUri,
          grant_types: model.grants,
          isFirstParty: model.isFirstParty,
          logo_uri: model.logoUri,
          policy_uri: model.policyUri,
          redirect_uris: model.redirectUris,
          response_types: model.responseTypes,
          scope: model.scopes.join(' '),
          token_endpoint_auth_method: model.tokenEndpointAuthMethod,
          tos_uri: model.tosUri,
        };
        // oidc-provider's client schema treats any non-undefined value as "provided" and
        // rejects null for optional string fields (`must be a non-empty string if provided`),
        // so nullable DB columns must be stripped instead of passed through.
        for (const key of Object.keys(clientMetadata)) {
          if (clientMetadata[key] === null || clientMetadata[key] === undefined)
            delete clientMetadata[key];
        }
        return clientMetadata;
      }

      // If record has expired, return undefined
      if (model.expiresAt && new Date() > new Date(model.expiresAt)) {
        log('[%s] Record expired (expiresAt: %s), returning undefined', this.name, model.expiresAt);
        return undefined;
      }

      // If record has been consumed, check if within grace period
      if (model.consumedAt) {
        // For RefreshToken, allow reuse within grace period
        if (this.name === 'RefreshToken') {
          const consumedAt = new Date(model.consumedAt);
          const gracePeriodEnd = new Date(
            consumedAt.getTime() + REFRESH_TOKEN_GRACE_PERIOD_SECONDS * 1000,
          );
          const now = new Date();

          if (now <= gracePeriodEnd) {
            // Within grace period, allow reuse for retry scenarios
            log(
              '[RefreshToken] Token consumed at %s but within grace period (ends %s), allowing reuse',
              consumedAt.toISOString(),
              gracePeriodEnd.toISOString(),
            );
            return model.data;
          }

          log(
            '[RefreshToken] Token consumed at %s, grace period expired at %s, returning undefined',
            consumedAt.toISOString(),
            gracePeriodEnd.toISOString(),
          );
          return undefined;
        }

        // For other token types, consumed means invalid
        log(
          '[%s] Record already consumed (consumedAt: %s), returning undefined',
          this.name,
          model.consumedAt,
        );
        return undefined;
      }

      if (this.name === 'Grant') rememberGrantIssuer(id, model.data);

      log('[%s] Successfully found and returning record data', this.name);
      return model.data;
    } catch (error) {
      reportFailure(this.name, 'find', id, error);
      return undefined;
    }
  }

  /**
   * Find model instance by userCode (only for device flow)
   */
  async findByUserCode(userCode: string): Promise<any> {
    log('[DeviceCode] findByUserCode called');

    if (this.name !== 'DeviceCode') {
      const error = 'findByUserCode can only be used for DeviceCode model';
      log('ERROR: %s', error);
      throw new Error(error);
    }

    try {
      log('[DeviceCode] Executing findByUserCode DB query');
      const result = await this.db
        .select()
        .from(oidcDeviceCodes)
        .where(eq(oidcDeviceCodes.userCode, userCode))
        .limit(1);

      if (!result || result.length === 0) {
        log('[DeviceCode] No record found for the user code');
        return undefined;
      }

      const model = result[0];

      // If record has expired or been consumed, return undefined
      if (model.expiresAt && new Date() > new Date(model.expiresAt)) {
        log('[DeviceCode] Record expired (expiresAt: %s), returning undefined', model.expiresAt);
        return undefined;
      }

      if (model.consumedAt) {
        log(
          '[DeviceCode] Record already consumed (consumedAt: %s), returning undefined',
          model.consumedAt,
        );
        return undefined;
      }

      log('[DeviceCode] Successfully found and returning record data by userCode');
      return model.data;
    } catch (error) {
      // A user code is a credential while it waits for approval: not even a prefix is logged.
      reportFailure('DeviceCode', 'findByUserCode', undefined, error);
      return undefined;
    }
  }

  /**
   * Find interaction instance by uid
   */
  async findByUid(uid: string): Promise<any> {
    log('[Interaction] findByUid called - uid: %s', idPrefix(uid));
    const table = this.getTable();
    if (this.name === 'Session') {
      try {
        const jsonbUidEq = sql`${(table as any).data}->>'uid' = ${uid}`;
        // @ts-ignore
        const results = await this.db.select().from(table).where(jsonbUidEq).limit(1);
        if (!results || results.length === 0) {
          log('[Session] No record found by data.uid: %s', idPrefix(uid));
          return undefined;
        }

        const model = results[0] as any;
        // Check expiration
        if (model.expiresAt && model.expiresAt < new Date()) {
          log('[Session] Record found by data.uid but expired: %s', idPrefix(uid));
          await this.destroy(model.id); // Still use primary key id for deletion
          return undefined;
        }

        log('[Session] Found by data.uid, returning record data for uid %s', idPrefix(uid));
        return model.data;
      } catch (error) {
        reportFailure('Session', 'findByUid', uid, error);
      }
    }
    // Reuse find method implementation
    log('[Interaction] Delegating to find() method');
    return this.find(uid);
  }

  /**
   * Find session by user ID
   * Used for session pre-synchronization
   */
  async findSessionByUserId(userId: string): Promise<any> {
    log('[%s] findSessionByUserId called - userId: %s', this.name, userId);

    if (this.name !== 'Session') {
      log('[%s] findSessionByUserId - Not a Session model, returning undefined', this.name);
      return undefined;
    }

    const table = this.getTable();
    if (!table) {
      log('[%s] findSessionByUserId - No table for model, returning undefined', this.name);
      return undefined;
    }

    try {
      log('[%s] Executing findSessionByUserId DB query', this.name);
      const result = await this.db
        .select()
        .from(table)
        .where(eq((table as any).userId, userId))
        .limit(1);

      if (!result || result.length === 0) {
        log('[%s] No session found for userId: %s', this.name, userId);
        return undefined;
      }

      return (result[0] as { data: any }).data;
    } catch (error) {
      reportFailure(this.name, 'findSessionByUserId', userId, error);
      return undefined;
    }
  }

  /**
   * Destroy model instance
   */
  async destroy(id: string): Promise<void> {
    log('[%s] destroy called - id: %s', this.name, idPrefix(id));

    const table = this.getTable();
    if (!table) {
      log('[%s] destroy - No table for model, returning early', this.name);
      return;
    }

    try {
      log('[%s] Executing destroy DB operation', this.name);
      await this.db.delete(table).where(eq((table as any).id, id));
      log('[%s] Successfully destroyed record: %s', this.name, idPrefix(id));
    } catch (error) {
      throw reportFailure(this.name, 'destroy', id, error);
    }
  }

  /**
   * Mark model instance as consumed
   *
   * Only the first consumption is recorded. A RefreshToken reused inside its retry
   * window is consumed again by oidc-provider when it rotates, and moving `consumedAt`
   * forward on that call would keep restarting the window, so the old token would
   * never stop working as long as it is reused before the window ends.
   */
  async consume(id: string): Promise<void> {
    log('[%s] consume called - id: %s', this.name, idPrefix(id));

    const table = this.getTable();
    if (!table) {
      log('[%s] consume - No table for model, returning early', this.name);
      return;
    }

    try {
      log('[%s] Executing consume DB operation', this.name);
      await this.db
        .update(table)
        // @ts-ignore
        .set({ consumedAt: new Date() })
        .where(and(eq((table as any).id, id), isNull((table as any).consumedAt)));
      log('[%s] Successfully consumed record: %s', this.name, idPrefix(id));
    } catch (error) {
      throw reportFailure(this.name, 'consume', id, error);
    }
  }

  /**
   * Revoke all related model instances by grantId
   */
  async revokeByGrantId(grantId: string): Promise<void> {
    log('[%s] revokeByGrantId called - grantId: %s', this.name, idPrefix(grantId));

    // Grants themselves don't need to be revoked by grantId
    if (this.name === 'Grant') {
      log('[Grant] revokeByGrantId skipped for Grant model, as it is the grant itself');
      return;
    }

    // Pre-check if model name is valid, even if table is not directly used later
    this.getTable();

    try {
      log('[%s] Starting transaction for revokeByGrantId operations', this.name);

      // Use transaction to delete all records containing grantId, ensuring atomicity
      await this.db.transaction(async (tx) => {
        // All tables that may contain grantId
        const tables = [
          oidcAccessTokens,
          oidcAuthorizationCodes,
          oidcRefreshTokens,
          oidcDeviceCodes,
        ];

        for (const table of tables) {
          if ('grantId' in table) {
            log('[%s] Revoking records by grantId: %s', this.name, idPrefix(grantId));
            await tx.delete(table).where(eq((table as any).grantId, grantId));
          }
        }
      });

      log(
        '[%s] Successfully completed transaction for revoking all records by grantId: %s',
        this.name,
        idPrefix(grantId),
      );
    } catch (error) {
      throw reportFailure(this.name, 'revokeByGrantId', grantId, error);
    }
  }

  /**
   * Create adapter factory
   */
  static createAdapterFactory = (db: LobeChatDatabase) => {
    log('Creating adapter factory with database instance');
    return (name: string) => new OIDCAdapter(name, db);
  };
}

export { OIDCAdapter as DrizzleAdapter };
