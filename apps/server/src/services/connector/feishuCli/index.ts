import { type ConnectorOAuthCredentials, getConnectorMode } from '@lobechat/types';
import debug from 'debug';

import { AgentModel } from '@/database/models/agent';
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
 * redirect URI. The row is a `user_connectors` row without an MCP endpoint, so
 * tool discovery never turns it into MCP tools; the sandbox reads it instead
 * ({@link resolveFeishuCliAuth}).
 *
 * Scope: the row lives where it was connected, like every other connector. In
 * a workspace the first member to connect writes the shared row, so the
 * workspace's agents use their Feishu; a member connecting once the workspace
 * already shares one gets a private row, used by their own private agents.
 * The creator can switch a row between shared and private with
 * `connector.update`, under the same rules as any workspace connector.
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

/** The model for the scope the caller is in: their workspace, or their personal space. */
export const createFeishuCliConnectorModel = async (
  db: LobeChatDatabase,
  userId: string,
  workspaceId?: string | null,
) =>
  new ConnectorModel(
    db,
    userId,
    workspaceId || undefined,
    await KeyVaultsGateKeeper.initWithEnvKey(),
  );

/**
 * The caller's own Feishu row in the model's scope: in a workspace their
 * private row, else the shared row when they created it; in the personal space
 * their row. A shared row another member created is theirs to connect and
 * disconnect, not the caller's. Without `userId` (callers from before
 * workspace rows) the shared row counts whoever created it.
 */
export const findFeishuCliConnector = async (
  model: ConnectorModel,
  userId?: string,
): Promise<DecryptedConnector | null> => {
  const own = await model.findScopedByIdentifier(
    FEISHU_CLI_CONNECTOR_IDENTIFIER,
    undefined,
    undefined,
    'private',
  );
  if (own) return own;
  const shared = await model.findScopedByIdentifier(FEISHU_CLI_CONNECTOR_IDENTIFIER);
  if (!shared) return null;
  return userId === undefined || shared.userId === userId ? shared : null;
};

/**
 * Whether the run has a usable Feishu CLI connection, read like
 * {@link resolveFeishuCliAuth} resolves it but without decrypting anything or
 * refreshing a token: enabled, `connected` and carrying the app metadata. For
 * gates that decide whether to offer `lark-cli` at all.
 */
export const hasFeishuCliConnection = async (
  db: LobeChatDatabase,
  userId: string,
  run: FeishuCliRunTarget = {},
): Promise<boolean> => {
  const model = new ConnectorModel(db, userId, run.workspaceId || undefined);
  const [connector] = await model.resolveByIdentifiers([FEISHU_CLI_CONNECTOR_IDENTIFIER], {
    agentId: run.agentId,
    topicId: run.topicId,
  });
  return (
    !!connector?.isEnabled && connector.status === 'connected' && !!readFeishuCliMetadata(connector)
  );
};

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
  userId: string,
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
  const existing = await findFeishuCliConnector(model, userId);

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

  const row = {
    credentials,
    identifier: FEISHU_CLI_CONNECTOR_IDENTIFIER,
    isEnabled: true,
    metadata,
    name: app.brand === 'lark' ? 'Lark' : 'Feishu',
    sourceType: 'builtin',
    status: 'disconnected',
  } as const;
  // Shared by default; a workspace that already shares another member's
  // Feishu keeps it, and this one becomes the caller's private row.
  const claim = await model.createUnlessIdentifierHeld({ ...row, visibility: 'public' });
  if ('created' in claim) return claim.created.id;
  const created = await model.create({ ...row, visibility: 'private' });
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

/** The run a Feishu CLI command runs for; see {@link resolveFeishuCliAuth}. */
export interface FeishuCliRunTarget {
  agentId?: string;
  topicId?: string;
  workspaceId?: string | null;
}

/**
 * Whether the run's agent has the Feishu connector on: the per-agent switch
 * every connector has (`getConnectorMode`), on by default in agent mode. A run
 * without an agent, or whose agent is not found, keeps the account's
 * connection, as before the switch existed; a failed read hands nothing over.
 */
export const isFeishuCliOnForAgent = async (
  db: LobeChatDatabase,
  userId: string,
  agent: Pick<FeishuCliRunTarget, 'agentId' | 'workspaceId'> | undefined,
): Promise<boolean> => {
  if (!agent?.agentId) return true;
  let config: Awaited<ReturnType<AgentModel['getAgentToolPolicy']>>;
  try {
    config = await new AgentModel(db, userId, agent.workspaceId ?? undefined).getAgentToolPolicy(agent.agentId);
  } catch (error) {
    // Unknown switch: hand nothing over, but do not blame the Feishu connection
    // (a throw here would read as "reauthorize Feishu" to the user).
    log('Failed to read the Feishu switch of agent=%s: %O', agent.agentId, error);
    return false;
  }
  if (!config) return true;
  return (
    getConnectorMode(
      config.plugins ?? undefined,
      FEISHU_CLI_CONNECTOR_IDENTIFIER,
      config.chatConfig,
    ) === 'auto'
  );
};

/**
 * The run's Feishu CLI credentials with a usable access token, refreshing it
 * when it is about to expire. The row is resolved like any connector of the
 * run (`ConnectorModel.resolveByIdentifiers`): a workspace run uses the shared
 * row, and a private agent's run in its own topic its owner's private row
 * first. Undefined when no Feishu is connected for the run (or it is
 * disabled), or the run's agent has Feishu turned off; null when it is
 * connected but unusable right now.
 */
export const resolveFeishuCliAuth = async (
  db: LobeChatDatabase,
  userId: string,
  run: FeishuCliRunTarget = {},
): Promise<FeishuCliAuth | null | undefined> => {
  if (!(await isFeishuCliOnForAgent(db, userId, run))) {
    log('Feishu is turned off for agent=%s', run.agentId);
    return;
  }
  const scoped = await createFeishuCliConnectorModel(db, userId, run.workspaceId);
  const [connector] = await scoped.resolveByIdentifiers([FEISHU_CLI_CONNECTOR_IDENTIFIER], {
    agentId: run.agentId,
    topicId: run.topicId,
  });
  if (!connector?.isEnabled || connector.status === 'disconnected') return;
  // `error` means Feishu refused the stored grant: only reconnecting helps.
  if (connector.status === 'error') return null;
  // A private agent's workspace run may resolve its owner's personal row,
  // which only the personal scope can write.
  const model = scoped.forRow(connector);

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
