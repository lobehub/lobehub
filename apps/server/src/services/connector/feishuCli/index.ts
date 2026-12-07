import type { ConnectorOAuthCredentials } from '@lobechat/types';
import debug from 'debug';

import { ConnectorModel, type DecryptedConnector } from '@/database/models/connector';
import type { LobeChatDatabase } from '@/database/type';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import type { FeishuRegistrationBrand } from '@/server/services/bot/platforms/feishu/registration';

import {
  type FeishuAppCredentials,
  FeishuReauthorizationRequiredError,
  type FeishuUserTokens,
  refreshFeishuUserToken,
} from './userAuth';

export { FEISHU_CLI_APP_ADDONS, FEISHU_CLI_AUTHORIZATION_SCOPE } from './scopes';
export * from './userAuth';

const log = debug('lobe-server:connector:feishu-cli');

/**
 * The Feishu CLI connector: Feishu / Lark reached through `lark-cli` in the
 * cloud sandbox rather than through an MCP server.
 *
 * Connecting creates a Feishu app in the user's own tenant (scan to create)
 * and then authorizes a user token for it (device flow); neither step uses a
 * redirect URI. The row is a personal `user_connectors` row without an MCP
 * endpoint, so tool discovery never turns it into MCP tools; the sandbox reads
 * it instead ({@link resolveFeishuCliAuth}).
 *
 * Storage:
 * - `metadata.feishuCli`: `{ appId, brand, openId? }` (not secret).
 * - `credentials` (encrypted): an `oauth2` slot carrying the app secret as
 *   `clientSecret` and the user tokens. Before the user authorizes, the slot
 *   holds only the app secret and the row stays `disconnected`.
 */
export const FEISHU_CLI_CONNECTOR_IDENTIFIER = 'feishu';

/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export interface FeishuCliMetadata {
  appId: string;
  brand: FeishuRegistrationBrand;
  openId?: string;
}

export interface FeishuCliAuth {
  accessToken: string;
  appId: string;
  brand: FeishuRegistrationBrand;
}

export const readFeishuCliMetadata = (
  connector: Pick<DecryptedConnector, 'metadata'>,
): FeishuCliMetadata | undefined => {
  const value = connector.metadata?.feishuCli as Partial<FeishuCliMetadata> | undefined;
  if (!value?.appId || (value.brand !== 'feishu' && value.brand !== 'lark')) return;
  return { appId: value.appId, brand: value.brand, ...(value.openId && { openId: value.openId }) };
};

const oauthSlot = (connector: DecryptedConnector): ConnectorOAuthCredentials | undefined =>
  connector.credentials?.type === 'oauth2' ? connector.credentials : undefined;

/**
 * The connector is always the caller's personal row: Feishu authorizes one
 * person, and a workspace run of theirs uses their own Feishu.
 */
export const createFeishuCliConnectorModel = async (db: LobeChatDatabase, userId: string) =>
  new ConnectorModel(db, userId, undefined, await KeyVaultsGateKeeper.initWithEnvKey());

export const findFeishuCliConnector = (model: ConnectorModel) =>
  model.findScopedByIdentifier(FEISHU_CLI_CONNECTOR_IDENTIFIER);

/** The created app's credentials, or undefined when the row has none. */
export const readFeishuAppCredentials = (
  connector: DecryptedConnector,
): FeishuAppCredentials | undefined => {
  const metadata = readFeishuCliMetadata(connector);
  const appSecret = oauthSlot(connector)?.clientSecret;
  if (!metadata || !appSecret) return;
  return { appId: metadata.appId, appSecret, brand: metadata.brand };
};

const serializeCredentials = (appSecret: string, tokens?: FeishuUserTokens) =>
  JSON.stringify({
    accessToken: tokens?.accessToken ?? '',
    clientSecret: appSecret,
    type: 'oauth2',
    ...(tokens?.expiresAt && { expiresAt: tokens.expiresAt }),
    ...(tokens?.refreshToken && { refreshToken: tokens.refreshToken }),
    ...(tokens?.scope && { scope: tokens.scope }),
  } satisfies ConnectorOAuthCredentials);

/**
 * Save an app the user just created. Replaces any earlier app on the row (a
 * reconnect creates a new one), which also drops the earlier user tokens.
 */
export const saveFeishuCliApp = async (
  model: ConnectorModel,
  app: FeishuAppCredentials & { openId?: string },
): Promise<string> => {
  const metadata = {
    feishuCli: {
      appId: app.appId,
      brand: app.brand,
      ...(app.openId && { openId: app.openId }),
    } satisfies FeishuCliMetadata,
  };
  const credentials = serializeCredentials(app.appSecret);
  const existing = await findFeishuCliConnector(model);

  if (existing) {
    // The row may be left over from the old Feishu MCP entry (a client with a
    // stale catalog creates a custom MCP row before its OAuth fails): make it a
    // CLI connector again, or tool discovery would keep treating it as MCP.
    await model.update(existing.id, {
      credentials,
      isEnabled: true,
      mcpConnectionType: null,
      mcpServerUrl: null,
      mcpStdioConfig: null,
      metadata: { ...existing.metadata, ...metadata },
      name: app.brand === 'lark' ? 'Lark' : 'Feishu',
      oidcConfig: null,
      sourceType: 'builtin',
      status: 'disconnected',
      tokenExpiresAt: null,
    });
    return existing.id;
  }

  const created = await model.create({
    credentials,
    identifier: FEISHU_CLI_CONNECTOR_IDENTIFIER,
    isEnabled: true,
    metadata,
    name: app.brand === 'lark' ? 'Lark' : 'Feishu',
    sourceType: 'builtin',
    status: 'disconnected',
  });
  return created.id;
};

export const saveFeishuCliUserTokens = async (
  model: ConnectorModel,
  connector: DecryptedConnector,
  app: FeishuAppCredentials,
  tokens: FeishuUserTokens,
) => {
  await model.update(connector.id, {
    credentials: serializeCredentials(app.appSecret, tokens),
    status: 'connected',
    tokenExpiresAt: new Date(tokens.expiresAt),
  });
};

/** One refresh per connector at a time within this process: Feishu rotates refresh tokens. */
const inflightRefreshes = new Map<string, Promise<FeishuCliAuth | null>>();

const refreshAndStore = async (
  model: ConnectorModel,
  connector: DecryptedConnector,
  app: FeishuAppCredentials,
  refreshToken: string,
): Promise<FeishuCliAuth | null> => {
  try {
    const tokens = await refreshFeishuUserToken(app, refreshToken);
    await saveFeishuCliUserTokens(model, connector, app, {
      ...tokens,
      refreshToken: tokens.refreshToken ?? refreshToken,
    });
    return { accessToken: tokens.accessToken, appId: app.appId, brand: app.brand };
  } catch (error) {
    if (!(error instanceof FeishuReauthorizationRequiredError)) {
      log('Feishu token refresh failed for connector=%s: %O', connector.id, error);
      return null;
    }
    // Another process may have rotated the token first: use its result.
    const latest = await model.findById(connector.id);
    const slot = latest ? oauthSlot(latest) : undefined;
    if (slot?.accessToken && slot.expiresAt && slot.expiresAt - Date.now() > REFRESH_MARGIN_MS)
      return { accessToken: slot.accessToken, appId: app.appId, brand: app.brand };

    log('Feishu authorization revoked or expired for connector=%s', connector.id);
    await model.updateStatus(connector.id, 'error');
    return null;
  }
};

/**
 * The caller's Feishu CLI credentials with a usable access token, refreshing
 * it when it is about to expire. Undefined when the user has not connected
 * Feishu (or disabled it); null when it is connected but unusable right now.
 */
export const resolveFeishuCliAuth = async (
  db: LobeChatDatabase,
  userId: string,
): Promise<FeishuCliAuth | null | undefined> => {
  const model = await createFeishuCliConnectorModel(db, userId);
  const connector = await findFeishuCliConnector(model);
  if (!connector?.isEnabled || connector.status === 'disconnected') return;
  // `error` means Feishu refused the stored grant: only reconnecting helps.
  if (connector.status === 'error') return null;

  const app = readFeishuAppCredentials(connector);
  const slot = oauthSlot(connector);
  if (!app || !slot?.accessToken) return null;

  if (!slot.expiresAt || slot.expiresAt - Date.now() > REFRESH_MARGIN_MS)
    return { accessToken: slot.accessToken, appId: app.appId, brand: app.brand };
  if (!slot.refreshToken) return null;

  const pending = inflightRefreshes.get(connector.id);
  if (pending) return pending;
  const refresh = refreshAndStore(model, connector, app, slot.refreshToken).finally(() =>
    inflightRefreshes.delete(connector.id),
  );
  inflightRefreshes.set(connector.id, refresh);
  return refresh;
};
