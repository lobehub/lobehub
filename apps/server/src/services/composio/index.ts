import { COMPOSIO_APP_TYPES } from '@lobechat/const';
import type { LobeToolManifest } from '@lobechat/context-engine';
import type { LobeChatDatabase } from '@lobechat/database';
import {
  injectConnectorLinkParam,
  isConnectorLinkParam,
  resolveConnectorLinkParam,
} from '@lobechat/mecha';
import type { CustomPluginParams, ResolvedConnectorRef } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';
import debug from 'debug';

import {
  ConnectorModel,
  type ConnectorRunTarget,
  type DecryptedConnector,
} from '@/database/models/connector';
import { ConnectorToolModel } from '@/database/models/connectorTool';
import { PluginModel } from '@/database/models/plugin';
import {
  type ComposioAccount,
  listComposioAccounts,
  listSelectableComposioAccounts,
} from '@/database/utils/composioAccounts';
import {
  getComposioClient,
  isComposioClientAvailable,
  isComposioConnectedAccountNotFoundError,
} from '@/libs/composio';
import {
  ConnectorLinkSelectionError,
  selectConnectorLink,
} from '@/server/services/connector/links';
import { type ToolExecutionResult } from '@/server/services/toolExecution/types';

import { selectLegacyComposioMirrors, VALID_COMPOSIO_IDENTIFIERS } from './legacyMirrors';

const log = debug('lobe-server:composio-service');

/**
 * Refuse a call that names an account through a selector this connection does
 * not have (`known` are the names it does): it was picked on a connector that
 * is gone since, so the account that would run here is another one.
 */
const refuseStaleSelection = (args: Record<string, unknown>, known: string[] = []) => {
  const isStale = Object.entries(args).some(
    ([name, value]) =>
      isConnectorLinkParam(name) &&
      !known.includes(name) &&
      typeof value === 'string' &&
      value.startsWith('lnk_'),
  );
  if (isStale)
    throw new ConnectorLinkSelectionError(
      'The selected account no longer exists. Ask the user which account to use.',
    );
};

export interface ComposioToolExecuteParams {
  /**
   * Agent scope: prefer the agent-owned connector row (`agent_id = agentId`)
   * for this identifier, so a service-account agent runs off its own Composio
   * account instead of the caller's (Agent > Workspace/Personal).
   */
  agentId?: string;
  args: Record<string, any>;
  identifier: string;
  /** A share visitor's run: account names are the owner's and never shown. */
  isShareVisitor?: boolean;
  toolSlug: string;
  /**
   * The topic the run writes into. A private agent's own topic lets it use its
   * owner's private Composio connection (see `ConnectorRunTarget`).
   */
  topicId?: string;
}

export interface ComposioServiceOptions {
  db?: LobeChatDatabase;
  userId?: string;
  /**
   * Workspace scope. When set, connector/plugin rows resolve within the team
   * workspace instead of the caller's personal scope (fixes workspace-installed
   * Composio connectors being invisible at runtime).
   */
  workspaceId?: string;
}

export interface ResolvedComposioCall {
  /** Name of the account to tell the model, when the connection has several. */
  accountName?: string;
  /** The tool's own arguments, without the account selector. */
  args: Record<string, unknown>;
  connectedAccountId: string;
  connector?: ResolvedConnectorRef;
  ownerUserId: string;
}

/**
 * One row per identifier from rows already ranked per identifier (the first
 * of each identifier wins, as in `resolveAll`), in identifier order.
 */
const pickSharedConnectorRows = (rows: readonly DecryptedConnector[]): DecryptedConnector[] => {
  const byIdentifier = new Map<string, DecryptedConnector>();
  for (const row of rows) {
    if (!byIdentifier.has(row.identifier)) byIdentifier.set(row.identifier, row);
  }
  return [...byIdentifier.values()].sort((a, b) => a.identifier.localeCompare(b.identifier));
};

/**
 * Server-side Composio runtime.
 *
 * Source of truth is `user_connectors` (+ `user_connector_tools`): a Composio
 * connection lives on a connector row whose `metadata.composio` carries the
 * runtime config (`connectedAccountId`). The legacy `user_installed_plugins`
 * projection is still read as a **fallback** for connections created before the
 * dual-write landed, so no data migration is required.
 */
export class ComposioService {
  private pluginModel?: PluginModel;
  private connectorModel?: ConnectorModel;
  private connectorToolModel?: ConnectorToolModel;
  private userId?: string;
  private workspaceId?: string;

  constructor(options: ComposioServiceOptions = {}) {
    const { db, userId, workspaceId } = options;
    this.userId = userId;
    this.workspaceId = workspaceId;

    if (db && userId) {
      // Scope to the caller's workspace (personal when undefined). Agent-scoped
      // resolution is a per-call refinement on top of this, applied via the
      // connector model's resolve* methods.
      this.pluginModel = new PluginModel(db, userId, workspaceId);
      this.connectorModel = new ConnectorModel(db, userId, workspaceId);
      this.connectorToolModel = new ConnectorToolModel(db, userId, workspaceId, { agentRun: true });
    }

    log(
      'ComposioService initialized: hasDB=%s, hasUserId=%s, hasWorkspace=%s, isClientAvailable=%s',
      !!db,
      !!userId,
      !!workspaceId,
      isComposioClientAvailable(),
    );
  }

  async executeComposioTool(params: ComposioToolExecuteParams): Promise<ToolExecutionResult> {
    const { identifier, toolSlug, args, agentId, isShareVisitor, topicId } = params;
    let accountName: string | undefined;
    let resolvedConnectedAccountId: string | undefined;
    let resolvedConnector: ResolvedConnectorRef | undefined;

    log('executeComposioTool: %s/%s with args: %O', identifier, toolSlug, args);

    if (!VALID_COMPOSIO_IDENTIFIERS.has(identifier)) {
      return {
        content: `Composio app "${identifier}" is not supported`,
        error: {
          code: 'COMPOSIO_APP_UNSUPPORTED',
          message: `Composio app ${identifier} is not supported`,
        },
        success: false,
      };
    }

    if (!isComposioClientAvailable()) {
      return {
        content: 'Composio service is not configured on server',
        error: { code: 'COMPOSIO_NOT_CONFIGURED', message: 'Composio API key not found' },
        success: false,
      };
    }

    if (!this.userId || (!this.connectorModel && !this.pluginModel)) {
      return {
        content: 'Composio service is not properly initialized',
        error: {
          code: 'COMPOSIO_NOT_INITIALIZED',
          message: 'Database and userId are required for Composio tool execution',
        },
        success: false,
      };
    }

    try {
      const account = await this.resolveComposioAccount(
        identifier,
        { agentId, topicId },
        { args, isShareVisitor, toolSlug },
      );
      if (!account) {
        return {
          content: `Composio configuration not found for server "${identifier}"`,
          error: {
            code: 'COMPOSIO_CONFIG_NOT_FOUND',
            message: `Composio configuration missing for ${identifier}`,
          },
          success: false,
        };
      }

      const { connectedAccountId, ownerUserId } = account;
      resolvedConnectedAccountId = connectedAccountId;
      resolvedConnector = account.connector;
      accountName = account.accountName;

      log(
        'executeComposioTool: calling Composio API with connectedAccountId=%s, ownerUserId=%s',
        connectedAccountId,
        ownerUserId,
      );

      const composioClient = getComposioClient();
      const result = await (composioClient.tools as any).execute(toolSlug, {
        arguments: account.args,
        connectedAccountId,
        // Toolkit version resolves to "latest"; allow manual execution without a
        // pinned version (Composio otherwise throws ComposioToolVersionRequiredError).
        dangerouslySkipVersionCheck: true,
        // The Composio user entity that OWNS this connected account — the user who
        // linked it (`connectedAccounts.link(ownerUserId, …)` at connection time),
        // NOT the caller. In a workspace, a member running a shared agent resolves
        // another user's connector; passing the caller's id would fail Composio's
        // account/entity validation ("Error executing the tool"). See
        // resolveComposioAccount.
        userId: ownerUserId,
      });

      log('executeComposioTool: response: %O', result);

      const data = result as any;
      const content = data?.data || data?.result || data;

      let resultContent = '';
      if (typeof content === 'string') {
        resultContent = content;
      } else if (Array.isArray(content)) {
        resultContent = content
          .map((item: any) => {
            if (typeof item === 'string') return item;
            if (item.type === 'text' && item.text) return item.text;
            return JSON.stringify(item);
          })
          .join('\n');
      } else {
        resultContent = JSON.stringify(content);
      }

      return { content: resultContent, success: true };
    } catch (error) {
      if (error instanceof ConnectorLinkSelectionError) {
        return {
          content: error.message,
          error: { code: 'COMPOSIO_ACCOUNT_SELECTION', message: error.message },
          success: false,
        };
      }
      const err = error as Error;
      if (
        resolvedConnectedAccountId &&
        resolvedConnector &&
        this.connectorModel &&
        isComposioConnectedAccountNotFoundError(error)
      ) {
        try {
          // The row may live in another scope than this service's (a private
          // agent resolving its owner's personal row): write the health state
          // through the row's own model, or the update silently matches nothing.
          await this.connectorModel
            .forRow(resolvedConnector)
            .markComposioConnectionUnavailable(resolvedConnector.id, resolvedConnectedAccountId);
        } catch (healthError) {
          // Persisting connector health must not replace the original remote tool error.
          log('executeComposioTool: failed to persist connector health: %O', healthError);
        }
      }
      console.error(
        'ComposioService.executeComposioTool error %s/%s: %O',
        identifier,
        toolSlug,
        err,
      );

      return {
        content: accountName
          ? `The call using account '${accountName}' failed. Do not switch to another account without the user's consent. ${err.message}`
          : err.message,
        error: { code: 'COMPOSIO_ERROR', message: err.message },
        success: false,
      };
    }
  }

  /**
   * Resolve the Composio connected account for an identifier, together with the
   * user entity that OWNS it. Connector metadata first (new path), preferring the
   * agent-owned row when an `agentId` is given (Agent > Workspace/Personal);
   * plugin customParams as fallback (old connections without a connector
   * projection).
   *
   * `ownerUserId` is the Composio entity the account is bound to and MUST be the
   * `userId` passed to `tools.execute`. In a workspace a member runs a shared
   * agent whose connector belongs to another user; the caller's id would not
   * match. It is read from `metadata.composio.linkedByUserId` (the user who
   * actually linked the current account) and falls back to the row creator
   * (`userId`) for rows written before that field existed — the two diverge when
   * a workspace owner reconnects a member-created connector.
   *
   * Every path that runs a Composio account resolves it here (the agent
   * runtime and the manual `tools.composio.executeAction`), so a connector the
   * caller may not use is not served from its plugin mirror on any of them.
   *
   * With several accounts, the call's arguments name the one it runs on;
   * `args` comes back without that selector. Throws
   * {@link ConnectorLinkSelectionError} when they name none, or one that cannot
   * run, instead of picking another person's mailbox for the model.
   */
  async resolveComposioAccount(
    identifier: string,
    target: ConnectorRunTarget,
    call: { args?: Record<string, unknown>; isShareVisitor?: boolean; toolSlug?: string } = {},
  ): Promise<ResolvedComposioCall | undefined> {
    const args = call.args ?? {};
    if (this.connectorModel) {
      const [connector] = await this.connectorModel.resolveByIdentifiers([identifier], target);
      if (connector?.metadata?.composio?.connectedAccountId) {
        const ref = {
          id: connector.id,
          userId: connector.userId,
          workspaceId: connector.workspaceId,
        };
        const accounts = listSelectableComposioAccounts(connector);
        // One account needs no selector, unless a conversation that saw several
        // still names one: then it must be the one that is left.
        if (accounts.length > 1 || Object.keys(args).some(isConnectorLinkParam)) {
          const tools = await this.connectorToolModel!.queryByConnector(connector.id);
          const param = resolveConnectorLinkParam(tools.map((tool) => tool.inputSchema));
          const schema: unknown = tools.find(
            (tool) => tool.toolName === call.toolSlug,
          )?.inputSchema;
          const properties =
            isRecord(schema) && isRecord(schema.properties) ? schema.properties : {};
          const declared = Object.keys(properties);
          refuseStaleSelection(args, [param, ...declared]);
          if (accounts.length > 1 || Object.hasOwn(args, param))
            return { ...this.selectAccount(accounts, args, param, call), connector: ref };
        }

        const [first] = listComposioAccounts(connector);
        return {
          args,
          connectedAccountId: first.connectedAccountId,
          connector: ref,
          ownerUserId: first.ownerUserId,
        };
      }
    }

    if (!this.pluginModel) return undefined;

    const [mirror] = await selectLegacyComposioMirrors(
      await this.pluginModel.queryComposioMirrors([identifier]),
      this.connectorModel,
    );
    if (!mirror) return undefined;
    refuseStaleSelection(args);
    return { args, connectedAccountId: mirror.connectedAccountId, ownerUserId: mirror.ownerUserId };
  }

  private selectAccount(
    accounts: ComposioAccount[],
    args: Record<string, unknown>,
    param: string,
    { isShareVisitor }: { isShareVisitor?: boolean },
  ): Omit<ResolvedComposioCall, 'connector'> {
    const { argsStr, link, linkName } = selectConnectorLink(
      accounts.map((account) => ({ account, id: account.linkId, name: account.name })),
      { argsStr: JSON.stringify(args), isShareVisitor, param },
    );
    const { connectedAccountId, ownerUserId, status } = link.account;
    if (status !== 'ACTIVE')
      throw new ConnectorLinkSelectionError(
        `Account '${linkName}' is no longer authorized. Ask the user to re-authorize it in Settings > Connectors. Do not switch to another account without the user's consent.`,
      );
    return { accountName: linkName, args: JSON.parse(argsStr), connectedAccountId, ownerUserId };
  }

  /**
   * @param options.identifiers Read only these identifiers instead of every
   * connection, so a share run never resolves a connection the owner did not
   * grant.
   */
  async getComposioManifests(
    target: ConnectorRunTarget = {},
    options?: {
      /**
       * Connector rows the caller already resolved for this same target,
       * every scope row included and ranked per identifier. Used instead of
       * resolving again; only without an identifier filter.
       */
      connectors?: Promise<readonly DecryptedConnector[] | undefined>;
      identifiers?: string[];
      /** A share visitor's run: accounts are numbered, their names are the owner's. */
      isShareVisitor?: boolean;
      /**
       * The installed plugins the caller already read this turn. In personal
       * scope every such row is this user's, so the legacy mirrors below are
       * filtered from it in memory instead of read again; a workspace scope
       * keeps the live read, whose rows carry their author's id.
       */
      installedPlugins?: Promise<
        readonly {
          customParams?: CustomPluginParams | null;
          identifier: string;
          manifest?: LobeToolManifest | null;
        }[]
      >;
    },
  ): Promise<LobeToolManifest[]> {
    const manifests: LobeToolManifest[] = [];
    const coveredIdentifiers = new Set<string>();
    const identifiers = options?.identifiers?.filter((id) => VALID_COMPOSIO_IDENTIFIERS.has(id));
    if (identifiers?.length === 0) return manifests;

    // 1. Connector-based (new path): rows whose metadata.composio marks them as
    //    Composio connectors and are ACTIVE. Tool defs come from
    //    user_connector_tools (all of them, so disabled tools stay visible for
    //    downstream permission patching). Resolved agent-aware: an agent-owned
    //    Composio connector shadows the base one for the same identifier.
    if (this.connectorModel && this.connectorToolModel) {
      try {
        const sharedRows =
          !identifiers && options?.connectors ? await options.connectors : undefined;
        const connectors = sharedRows
          ? pickSharedConnectorRows(sharedRows)
          : identifiers
            ? await this.connectorModel.resolveByIdentifiers(identifiers, target)
            : await this.connectorModel.resolveAll(target);
        const composioConnectors = connectors.filter(
          (c) =>
            VALID_COMPOSIO_IDENTIFIERS.has(c.identifier) &&
            c.isEnabled &&
            c.metadata?.composio?.status === 'ACTIVE',
        );

        if (composioConnectors.length > 0) {
          const tools = await this.connectorToolModel.queryAllByConnectorIds(
            composioConnectors.map((c) => c.id),
          );
          const toolsByConnector = new Map<string, typeof tools>();
          for (const tool of tools) {
            const list = toolsByConnector.get(tool.userConnectorId) ?? [];
            list.push(tool);
            toolsByConnector.set(tool.userConnectorId, list);
          }

          for (const connector of composioConnectors) {
            const connectorTools = toolsByConnector.get(connector.id) ?? [];
            if (connectorTools.length === 0) continue;

            const appType = COMPOSIO_APP_TYPES.find((t) => t.identifier === connector.identifier);
            const label = connector.name || appType?.label || connector.identifier;

            const accounts = listSelectableComposioAccounts(connector).map((account, index) => ({
              id: account.linkId,
              name: options?.isShareVisitor ? `Account ${index + 1}` : account.name,
            }));
            const param = resolveConnectorLinkParam(connectorTools.map((t) => t.inputSchema));

            manifests.push({
              api: connectorTools.map((t) => {
                const parameters = (t.inputSchema ?? { properties: {}, type: 'object' }) as Record<
                  string,
                  unknown
                >;
                return {
                  description: t.description ?? '',
                  name: t.toolName,
                  parameters:
                    accounts.length > 1
                      ? injectConnectorLinkParam(parameters, accounts, param)
                      : parameters,
                };
              }),
              author: 'Composio',
              homepage: 'https://composio.dev',
              identifier: connector.identifier,
              meta: {
                avatar: connector.metadata?.avatar || '☁️',
                description: `Composio: ${label}`,
                tags: ['composio', 'mcp'],
                title: label,
              },
              type: 'builtin',
              version: '1.0.0',
            } as LobeToolManifest);
            coveredIdentifiers.add(connector.identifier);
          }
        }
      } catch (error) {
        console.error('ComposioService.getComposioManifests (connector) error: %O', error);
      }
    }

    // 2. Plugin-based fallback (old path): only for identifiers not already
    //    covered by a connector projection. Preserves manifests for connections
    //    created before dual-write, so no migration is needed. The same legacy
    //    connection resolveComposioAccount runs: an active projection row no
    //    connector row stands behind, one per app.
    if (this.pluginModel) {
      try {
        const shared = this.workspaceId ? undefined : options?.installedPlugins;
        const mirrorRows = shared
          ? (await shared)
              .filter(
                (plugin) =>
                  !!plugin.customParams &&
                  typeof plugin.customParams === 'object' &&
                  'composio' in plugin.customParams &&
                  (!identifiers || identifiers.includes(plugin.identifier)),
              )
              .map((plugin) => ({ ...plugin, userId: this.userId! }))
          : await this.pluginModel.queryComposioMirrors(identifiers);
        const plugins = mirrorRows.filter((plugin) => !coveredIdentifiers.has(plugin.identifier));
        const mirrors = await selectLegacyComposioMirrors(plugins, this.connectorModel);

        for (const { plugin } of mirrors) {
          if (plugin.customParams?.composio?.status !== 'ACTIVE') continue;
          if (coveredIdentifiers.has(plugin.identifier) || !plugin.manifest) continue;
          coveredIdentifiers.add(plugin.identifier);
          const appType = COMPOSIO_APP_TYPES.find((t) => t.identifier === plugin.identifier);

          manifests.push({
            api: plugin.manifest.api || [],
            author: 'Composio',
            homepage: 'https://composio.dev',
            identifier: plugin.identifier,
            meta: plugin.manifest.meta || {
              avatar: '☁️',
              description: `Composio: ${appType?.label || plugin.identifier}`,
              tags: ['composio', 'mcp'],
              title: appType?.label || plugin.identifier,
            },
            type: 'builtin',
            version: '1.0.0',
          } as LobeToolManifest);
        }
      } catch (error) {
        console.error('ComposioService.getComposioManifests (plugin) error: %O', error);
      }
    }

    log('getComposioManifests: returning %d manifests', manifests.length);

    return manifests;
  }
}
