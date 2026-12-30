import type { DeviceAttachment } from '@lobechat/builtin-tool-remote-device';
import {
  hasCallableMcpEndpoint,
  isMarketplaceInstallRunnable,
  isOptInMcpConnector,
} from '@lobechat/const';
import type { LobeToolManifest } from '@lobechat/context-engine';
import { FILE_PREVIEW_CHARS } from '@lobechat/prompts';
import type { ChatTopicBotContext, FrozenCredentialFacts } from '@lobechat/types';
import { agentShareFileAccessScope, ordinaryFileAccessScope } from '@lobechat/types';
import debug from 'debug';
import pMap from 'p-map';

import { AgentAccountModel } from '@/database/models/agentAccount';
import { ConnectorModel, type DecryptedConnector } from '@/database/models/connector';
import { DocumentModel } from '@/database/models/document';
import { FileModel } from '@/database/models/file';
import type { UserConnectorToolItem } from '@/database/schemas';
import { visitorFileOwner } from '@/database/utils/visitorFile';
import { resolveSoleOwnDeviceId } from '@/helpers/executionTarget';
import { buildConnectorManifests } from '@/libs/mcp/buildConnectorManifests';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { resolveConversationDocumentScope } from '@/server/services/agentDocuments/conversationScope';
import {
  connectorLinksContextForRow,
  loadConnectorLinksMap,
  pickPrimaryLink,
  withLinkCredentials,
} from '@/server/services/connector/links';
import {
  refreshExpiredConnectorTokens,
  refreshExpiredLinkTokens,
} from '@/server/services/connector/tokens';
import {
  getRunSelectableDevices,
  getScopedOnlineDevices,
} from '@/server/services/deviceGateway/scopedDevices';
import {
  mayBeOversizedKnowledgeFile,
  visibleKnowledgeFiles,
} from '@/server/services/file/resolveKnowledgeFileContents';
import { isWebhookEnabled } from '@/server/services/inboundWebhook/featureGate';
import { listCredentialFacts } from '@/server/services/market/listCredentialFacts';
import { isMcpAppsEnabled } from '@/server/services/mcp/featureGate';

import type { ExecRunContext } from '../../types';
import { markDegradedStage, traceDiscoveryStage } from '../discoveryTracing';
import { hasSupportedEventConnector } from './eventConnectors';
import { readProjectToolScope } from './projectScope';
import type { ToolDiscoveryDeps } from './types';

const log = debug('lobe-server:ai-agent-service');

/**
 * Start a read now and keep its rejection for the caller's `await`.
 *
 * A promise that rejects before anything awaits it trips Node's
 * `unhandledRejection` even though this code does await it a few lines later,
 * so register a no-op handler on the original and hand the same promise back.
 */
const started = <T>(task: Promise<T>): Promise<T> => {
  task.catch(() => undefined);
  return task;
};

/** The run facts the read wave needs, captured when it starts. */
export interface ToolReadsContext {
  agentConfig: ExecRunContext['agentConfig'];
  attachedFileIds?: string[];
  botContext?: ChatTopicBotContext;
  /**
   * Snapshot of the candidate plugin ids taken when the wave starts — the
   * caller's list later gains turn-scoped builtins (topic reference, bot
   * message, multimodal understanding), and those must not reach connector
   * resolution or the stale-tools refresh.
   */
  candidateIds: string[];
  /** Whether this run can reach any device at all. */
  deviceGatewayConfigured: boolean;
  disabledPluginIds?: string[];
  exclusivePluginIds?: string[];
  isGoalTurn: boolean;
  /**
   * Explicit connector allowlist for custom toolsets. Ordinary agents use their
   * scoped connections, and shared agents use their grants.
   */
  optedInExtensionIds?: Set<string>;
  /**
   * Every identifier the agent turned on. Default discovery (no allowlist
   * above) reads a user-defined MCP only when it is listed here.
   */
  optedInIds?: Set<string>;
  /** Project the run belongs to (`appContext.projectId`). */
  projectId?: string;
  requestedDeviceId?: string;
  resolvedAgentId: string;
  shareGate: ExecRunContext['shareGate'];
  /**
   * The extension identifiers a share run may discover (connectors, Composio,
   * LobeHub Skills); only these are resolved, so an ungranted one never has
   * its credentials decrypted or its provider called. `undefined` = no gate.
   */
  shareGrantedExtensionIds?: Set<string>;
  /** The device the user sent this turn from (`metadata.sourceDevice.id`). */
  sourceDeviceId?: string;
  topicId: string;
}

/**
 * The credentials the run may reference, read once. Inside a workspace an agent
 * only sees the workspace's shared organization credentials, never the
 * operator's personal ones — the scope is recorded on the snapshot so a step in
 * another scope falls back to a live read.
 *
 * Never fails the turn: without an answer the steps read the list live, exactly
 * as they did before the snapshot existed.
 */
export const readCredentialFacts = async (
  deps: ToolDiscoveryDeps,
): Promise<FrozenCredentialFacts | undefined> => {
  try {
    const marketService = await deps.getMarketService();
    return {
      credentials: await listCredentialFacts(marketService.market, deps.workspaceId),
      workspaceId: deps.workspaceId,
    };
  } catch (error) {
    log('execAgent: failed to freeze credential facts: %O', error);
    return undefined;
  }
};

/** Connectors refreshed at once; each refresh may call its authorization server. */
const CONNECTOR_REFRESH_CONCURRENCY = 5;

/**
 * Manifests carry each connector's access token for the whole run, so refresh
 * expired OAuth tokens first. Rotated credentials are persisted encrypted,
 * which needs the gatekeeper; without one, keep the stored tokens.
 */
const refreshConnectorTokens = async <T extends DecryptedConnector>(
  deps: ToolDiscoveryDeps,
  gateKeeper: KeyVaultsGateKeeper | undefined,
  connectors: T[],
  onTimeout: () => void,
  anonymous = false,
): Promise<T[]> => {
  if (!gateKeeper || connectors.length === 0) return connectors;
  const model = new ConnectorModel(deps.db, deps.userId, deps.workspaceId, gateKeeper);
  const linksContext = { connectorModel: model };
  const map = await loadConnectorLinksMap(connectors, linksContext);
  return pMap(
    connectors,
    // Every row keeps what it was resolved with (its tool prefix among them)
    async (connector): Promise<T> => {
      const links = map.get(connector.id) ?? [];
      const choices = links.map(({ id, name, userId }, index) => ({
        id,
        name: anonymous ? `Account ${index + 1}` : name,
        userId,
      }));
      if (links.length > 1) return { ...connector, credentials: null, links: choices };
      const primary = pickPrimaryLink(links);
      if (primary) {
        // A private agent's personal connector refreshes in its own scope
        const rowContext = connectorLinksContextForRow(linksContext, connector);
        const [fresh] = await refreshExpiredLinkTokens(
          connector,
          [primary],
          rowContext.connectorModel,
          { onTimeout },
        );
        return { ...connector, ...withLinkCredentials(connector, fresh), links: choices };
      }
      const [fresh] = await refreshExpiredConnectorTokens([connector], model, { onTimeout });
      return { ...connector, ...fresh };
    },
    { concurrency: CONNECTOR_REFRESH_CONCURRENCY },
  );
};

/** A connector row the run resolved, with its tool prefix (`resolveToolSets`). */
type RunConnector = DecryptedConnector & { toolIdentifier: string };

/** Drop unfinished marketplace installs (see `isMarketplaceInstallRunnable`). */
const filterInstalledMarketplaceConnectors = <T extends DecryptedConnector>(
  connectors: T[],
  installedIds: Set<string>,
) =>
  connectors.filter((connector) =>
    isMarketplaceInstallRunnable(connector, installedIds.has(connector.identifier)),
  );

/** The connector rows one run resolves, before either read filters them. */
export interface ConnectorRows {
  discoverable: RunConnector[];
  /**
   * Whether the discoverable resolution ran to completion. Its failure
   * degrades to no rows (as that read always did), and a caller that needs
   * every scope row must not treat the partial union as complete.
   */
  discoverableComplete: boolean;
  main: RunConnector[];
}

/**
 * Resolve the run's invocation rows and its discoverable rows once. Both
 * reads below filter this same resolution; Composio's manifest read reuses
 * it too when every scope row is in the union (see `startToolReads`).
 */
const resolveConnectorRows = async (
  deps: ToolDiscoveryDeps,
  ctx: ToolReadsContext,
  gateKeeper: KeyVaultsGateKeeper | undefined,
): Promise<ConnectorRows> => {
  const target = { agentId: ctx.resolvedAgentId, topicId: ctx.topicId };
  const discoverableIds = ctx.shareGrantedExtensionIds ?? ctx.optedInExtensionIds;
  const unresolvedIds =
    !ctx.exclusivePluginIds && !ctx.isGoalTurn && discoverableIds
      ? [...discoverableIds].filter((identifier) => !ctx.candidateIds.includes(identifier))
      : undefined;
  // The main resolution failing fails the turn (its caller always saw that);
  // the discoverable one degrading to no rows keeps its own degrade-to-empty
  // contract instead of taking the main read down with it.
  const [mainResult, discoverableResult] = await Promise.allSettled([
    // One tool set per row: a private agent's own topic keeps the owner's
    // private and personal rows beside the shared one of an identifier
    ctx.candidateIds.length > 0
      ? deps.connectorModel.resolveToolSets(target, ctx.candidateIds, gateKeeper)
      : Promise.resolve<RunConnector[]>([]),
    ctx.exclusivePluginIds || ctx.isGoalTurn || unresolvedIds?.length === 0
      ? Promise.resolve<RunConnector[]>([])
      : deps.connectorModel.resolveToolSets(
          target,
          unresolvedIds,
          gateKeeper,
          unresolvedIds ? [] : [...ctx.candidateIds, ...(ctx.disabledPluginIds ?? [])],
        ),
  ]);
  if (mainResult.status === 'rejected') throw mainResult.reason;
  const discoverableComplete = discoverableResult.status === 'fulfilled';
  return {
    discoverable: discoverableComplete ? discoverableResult.value : [],
    discoverableComplete,
    main: mainResult.value,
  };
};

const readConnectors = async (
  deps: ToolDiscoveryDeps,
  ctx: ToolReadsContext,
  installedPluginIds: Promise<Set<string>>,
  connectorRows: Promise<ConnectorRows>,
  connectorGateKeeperPromise: Promise<KeyVaultsGateKeeper | undefined>,
) => {
  const connectorGateKeeper = await connectorGateKeeperPromise;

  return traceDiscoveryStage('connectors', async (span) => {
    let refreshTimeouts = 0;
    const onRefreshTimeout = () => {
      refreshTimeouts += 1;
    };
    // Started with the read below, not after it: a connector that is on is
    // resolved here, so this is the common path and must not queue behind the
    // invocation set's own resolution. Never rejects.
    const discoverableRead = readDiscoverableConnectors(
      deps,
      ctx,
      connectorGateKeeper,
      onRefreshTimeout,
      installedPluginIds,
      connectorRows,
    );
    const [{ main: resolved }, installedIds] = await Promise.all([
      connectorRows,
      installedPluginIds,
    ]);
    // OAuth can connect after installation was canceled. A connected row alone
    // must not make an unfinished marketplace install callable by a server run.
    const connectors = filterInstalledMarketplaceConnectors(resolved, installedIds);

    // Only connectors WITH a real MCP endpoint (mcpServerUrl, stdio or cloud) can replace plugins in the
    // manifest. Connectors WITHOUT an endpoint (e.g. Lobehub/Composio OAuth skills synced via
    // syncToolsFromClient) must continue using their original plugin executor path — otherwise
    // after humanIntervention approval the runtime tries to call mcpServerUrl='' and returns empty.
    const connectorsMcp = await refreshConnectorTokens(
      deps,
      connectorGateKeeper,
      connectors.filter(hasCallableMcpEndpoint),
      onRefreshTimeout,
      !!ctx.shareGate,
    );

    // Fetch ALL tools for all real-MCP connectors (including disabled tools) so that
    // buildConnectorManifests can show blocking descriptions for disabled tools.
    // The runtime hot-path still uses queryByConnectorIds (non-disabled only) elsewhere.
    const connectorTools =
      connectorsMcp.length > 0
        ? await deps.connectorToolModel.queryAllByConnectorIds(connectorsMcp.map((c) => c.id))
        : [];

    const discoverable = await discoverableRead;
    markDegradedStage(span, refreshTimeouts, 'connector token refreshes');

    return {
      connectorGateKeeper,
      connectors,
      connectorsMcp,
      hasEventConnector:
        !ctx.shareGate &&
        hasSupportedEventConnector([...connectorsMcp, ...discoverable.connectorsMcp]) &&
        (await isWebhookEnabled(deps.userId)),
      connectorTools,
      discoverableConnectorManifests: discoverable.manifests,
      discoverableConnectorsMcp: discoverable.connectorsMcp,
      discoverableConnectorTools: discoverable.tools,
    };
  });
};

/**
 * Connectors the agent turned on. A connector is two-state: on means the model
 * finds it through the activator, so it is resolved here rather than into the
 * invocation set. A custom MCP is stored as a connector, so without this
 * source one that is on is resolvable only on the turn that @-mentions it: the
 * next turn's activator answers "Not found" and the model's direct call is
 * rejected as an unknown name. Like installed plugins they are discoverable
 * but never enabled.
 *
 * A share run resolves only the connectors the share grants, by identifier:
 * `resolveAll` would decrypt every creator connector for a visitor turn.
 * Degrades to nothing on failure — widening discovery must not fail the run.
 */
const readDiscoverableConnectors = async (
  deps: ToolDiscoveryDeps,
  ctx: ToolReadsContext,
  gateKeeper: KeyVaultsGateKeeper | undefined,
  onRefreshTimeout: () => void,
  installedPluginIds: Promise<Set<string>>,
  connectorRows: Promise<ConnectorRows>,
): Promise<{
  connectorsMcp: RunConnector[];
  manifests: LobeToolManifest[];
  tools: UserConnectorToolItem[];
}> => {
  const none = { connectorsMcp: [], manifests: [], tools: [] };
  if (ctx.exclusivePluginIds || ctx.isGoalTurn) return none;
  try {
    const candidates = new Set(ctx.candidateIds);
    // Both cuts name what the run may discover: a share's grants, or the
    // connectors the agent turned on.
    const discoverableIds = ctx.shareGrantedExtensionIds ?? ctx.optedInExtensionIds;
    const unresolvedIds = discoverableIds
      ? [...discoverableIds].filter((identifier) => !candidates.has(identifier))
      : undefined;
    if (unresolvedIds?.length === 0) return none;
    // The rows the run resolved once, in its conversation (see `readConnectors`)
    const [{ discoverable: resolved }, installedIds] = await Promise.all([
      connectorRows,
      installedPluginIds,
    ]);
    const connectorsMcp = filterInstalledMarketplaceConnectors(resolved, installedIds).filter(
      (c) =>
        !candidates.has(c.identifier) &&
        !ctx.disabledPluginIds?.includes(c.identifier) &&
        // Default discovery covers the catalog's connections; a user-defined
        // MCP is off until the agent turns it on, except for legacy agent + MCP pairs.
        (!!discoverableIds ||
          !isOptInMcpConnector(c, ctx.agentConfig.createdAt) ||
          !!ctx.optedInIds?.has(c.identifier)) &&
        c.isEnabled &&
        c.status === 'connected' &&
        hasCallableMcpEndpoint(c),
    );
    if (connectorsMcp.length === 0) return none;

    const tools = await deps.connectorToolModel.queryAllByConnectorIds(
      connectorsMcp.map((c) => c.id),
    );
    const refreshed = await refreshConnectorTokens(
      deps,
      gateKeeper,
      connectorsMcp,
      onRefreshTimeout,
      !!ctx.shareGate,
    );
    return {
      connectorsMcp: refreshed,
      manifests: buildConnectorManifests(
        refreshed,
        tools,
        await isMcpAppsEnabled(deps.userId),
      ) as LobeToolManifest[],
      tools,
    };
  } catch (error) {
    log('execAgent: failed to read discoverable connectors: %O', error);
    return none;
  }
};

const readLobehubSkillManifests = async (
  deps: ToolDiscoveryDeps,
  ctx: ToolReadsContext,
): Promise<LobeToolManifest[]> => {
  // A share run lists tools only for granted providers; with none granted
  // the Market is not asked about the creator's connections at all.
  const providerIds = ctx.shareGrantedExtensionIds ? [...ctx.shareGrantedExtensionIds] : undefined;
  if (providerIds?.length === 0) return [];
  try {
    const marketService = await deps.getMarketService();
    return await traceDiscoveryStage('lobehub_skills', async (span) => {
      // The service degrades to fewer (or zero) manifests instead of
      // throwing, so count what it absorbed — otherwise a Market timeout
      // looks exactly like a user with no connected skills.
      let failureCount = 0;
      const manifests = await marketService.getLobehubSkillManifests({
        isShareVisitor: !!ctx.shareGate,
        onError: () => {
          failureCount += 1;
        },
        providerIds,
      });
      span.setAttribute('lobehub.tool_discovery.manifest_count', manifests.length);
      markDegradedStage(span, failureCount, 'skill discovery requests');
      return manifests;
    });
  } catch (error) {
    log('execAgent: failed to fetch lobehub skill manifests: %O', error);
    return [];
  }
};

/** The devices a run reads at discovery. */
export interface DevicePool {
  /** Live devices: the online set routing (`onlineDeviceIds`) reads. */
  online: DeviceAttachment[];
  /**
   * The caller's own personal devices a WORKSPACE run may additionally offer
   * the model (`getRunSelectableDevices`). Listed in the device tool's prompt
   * only: routing keeps reading `online`, so an agent's default device and the
   * "sole online device" rules do not change for workspace runs.
   */
  selectablePersonal?: DeviceAttachment[];
  /**
   * Managed cloud devices of this run's pool with no live connection. They are
   * always online for the model (the device tool's prompt lists them), but not
   * for routing, which wakes a bound one on its own.
   */
  sleepingCloud: DeviceAttachment[];
  /**
   * The user's only own online device, when exactly one is online
   * (`resolveSoleOwnDeviceId`). A personal pool only: workspace devices are
   * not the user's own. The web default for an agent with no stored target.
   */
  soleOwnDeviceId?: string;
}

const readDevicePool = async (
  deps: ToolDiscoveryDeps,
  ctx: ToolReadsContext,
): Promise<DevicePool> => {
  const { agentConfig, requestedDeviceId } = ctx;
  if (!ctx.deviceGatewayConfigured) return { online: [], sleepingCloud: [] };
  try {
    // Personal pool ∪ the current workspace pool, DB rows ⊕ gateway online,
    // tagged with `scope` and the user-set `friendlyName` alias (see
    // `getScopedOnlineDevices`) so the systemRole snapshot lets the model
    // tell a personal machine apart from its workspace-enrolled counterpart
    // (same physical machine under both principals). Keep only live devices:
    // downstream `onlineDeviceIds` / `deviceOnline` treat this list as the
    // online set.
    const scopedDevices = await traceDiscoveryStage('online_devices', () =>
      getScopedOnlineDevices(deps.db, deps.userId, deps.workspaceId),
    );
    let devices = scopedDevices.filter((d) => d.online);
    const sleepingCloud = scopedDevices.filter((d) => d.managed && !d.online);
    // Online rows of the personal pool (a workspace pool is tagged `workspace`
    // and never counts).
    const soleOwnDeviceId = resolveSoleOwnDeviceId(scopedDevices);

    // A workspace run that targets one of the caller's PERSONAL devices
    // needs that device visible in this run's pool — otherwise
    // `resolveExecutionPlan` treats it as offline (`bound-device-offline`)
    // and the run stays unrouted. The workspace pool never includes
    // personal devices by design (`getScopedOnlineDevices` enforces the
    // strict scope), so union the specific personal device in here. The
    // device is dispatchable because the gateway routes it by
    // `(userId, deviceId)` — the caller owns it.
    //
    // Candidates mirror the ids `resolveExecutionPlan` routes by:
    // - `agencyConfig.boundDeviceId`: the per-user override written by the
    //   `local` code path in `useSelectExecutionTarget`;
    // - `requestedDeviceId`: the desktop's own id sent with a `local` run
    //   (or the topic's pinned device, folded in by `turnSetup`). Without
    //   it, an agent whose stored target is `local` but which has no
    //   override is told the user's online desktop is offline. A `fixed`
    //   selection policy ignores it, as the resolver does.
    // - `sourceDeviceId`: the machine the user sent from, which an `auto`
    //   run routes to; only for `auto`, where the plan reads it.
    const isFixedSelection = agentConfig.agencyConfig?.executionTargetSelectionPolicy === 'fixed';
    const isAutoTarget = agentConfig.agencyConfig?.executionTarget === 'auto';
    const personalCandidateIds = [
      ...new Set(
        [
          agentConfig.agencyConfig?.boundDeviceId,
          isFixedSelection ? undefined : requestedDeviceId,
          isAutoTarget ? ctx.sourceDeviceId : undefined,
        ].filter((id): id is string => !!id && !devices.some((d) => d.deviceId === id)),
      ),
    ];
    if (deps.workspaceId && personalCandidateIds.length > 0) {
      const personalPool = await getScopedOnlineDevices(deps.db, deps.userId).catch(
        () => [] as DeviceAttachment[],
      );
      const personalMatches = personalPool.filter(
        (d) => d.online && personalCandidateIds.includes(d.deviceId),
      );
      if (personalMatches.length > 0) {
        devices = [...devices, ...personalMatches];
        log(
          'execAgent: augmented device pool with caller personal device(s) %o',
          personalMatches.map((d) => d.deviceId),
        );
      }
    }
    log(
      'execAgent: found %d online device(s), %d sleeping cloud device(s)',
      devices.length,
      sleepingCloud.length,
    );
    // Never for a share visitor: the run acts on someone else's agent.
    let selectablePersonal: DeviceAttachment[] | undefined;
    if (deps.workspaceId && !ctx.shareGate) {
      const selectable = await getRunSelectableDevices(
        deps.db,
        deps.userId,
        deps.workspaceId,
        scopedDevices,
      ).catch(() => scopedDevices);
      const listedIds = new Set(devices.map((d) => d.deviceId));
      selectablePersonal = selectable.filter(
        (d) => d.scope === 'personal' && d.online && !listedIds.has(d.deviceId),
      );
    }
    return { online: devices, selectablePersonal, sleepingCloud, soleOwnDeviceId };
  } catch (error) {
    log('execAgent: failed to query device list: %O', error);
    return { online: [], sleepingCloud: [] };
  }
};

const readAttachedFileTypes = async (
  deps: ToolDiscoveryDeps,
  ctx: ToolReadsContext,
): Promise<string[]> => {
  const { attachedFileIds, shareGate } = ctx;
  if (!attachedFileIds || attachedFileIds.length === 0) return [];
  const owner = visitorFileOwner(shareGate);
  const { userId, workspaceId } = owner ?? deps;
  const fileModel = new FileModel(deps.db, userId, workspaceId);
  const uniqueFileIds = Array.from(new Set(attachedFileIds));
  const fileRecords = await traceDiscoveryStage('attached_files', () =>
    fileModel.findByIds(
      uniqueFileIds,
      shareGate && !owner ? agentShareFileAccessScope(shareGate) : ordinaryFileAccessScope,
    ),
  );
  return fileRecords
    .filter((file) => !owner || file.userId === owner.userId)
    .map((file) => file.fileType || '');
};

/**
 * Whether this turn can send any file as a truncated preview (see `previewLongFileContent`):
 * an enabled agent file over the inline limit, or a parsed attachment of this turn or topic
 * longer than a preview. Attachments under the inline limit are still previewed once the
 * request's attachment budget is spent (`planAttachmentPreviews`), which is only known per step,
 * so any attachment a preview would shorten enables the tool.
 * Enables the attachments tool in the modes whose rules include it (agent / chat). The preview
 * only names `readAttachment` when the final tool set carries it (see `MessagesEngine`), so
 * custom / exclusive tool turns and share visitors fall back to a plain preview.
 */
const readHasOversizedFiles = async (
  deps: ToolDiscoveryDeps,
  ctx: ToolReadsContext,
): Promise<boolean> => {
  const { agentConfig, attachedFileIds, topicId } = ctx;
  // An unparsed file is resolved on demand by the context builder, so its length is not
  // known yet; `mayBeOversizedKnowledgeFile` keeps the tool available for that turn.
  const candidates = agentConfig.files?.filter(mayBeOversizedKnowledgeFile);
  if (candidates?.length) {
    const visible = await visibleKnowledgeFiles({
      agentId: ctx.resolvedAgentId,
      db: deps.db,
      files: candidates,
      scope: resolveConversationDocumentScope({
        agentShareVisitor: ctx.shareGate,
        botContext: ctx.botContext,
        topicId,
      }),
      userId: deps.userId,
      workspaceId: deps.workspaceId,
    });
    if (visible.length > 0) return true;
  }
  if (!topicId && !attachedFileIds?.length) return false;

  return traceDiscoveryStage('oversized_files', () =>
    new DocumentModel(deps.db, deps.userId, deps.workspaceId).hasFileDocumentsOverChars({
      fileIds: attachedFileIds,
      minChars: FILE_PREVIEW_CHARS,
      topicId,
    }),
  );
};

/**
 * Whether the executing agent owns at least one live mailbox. This is the fact
 * the tool rules read to decide whether the email tool ships this turn: the
 * addresses and inbox reach the model as context, so the tool is enabled only
 * when there is something for it to act on.
 *
 * Only `mail` counts. The account layer also holds wallets and service logins,
 * which the email tool can neither read nor send from — gating on any account
 * would ship a schema the model cannot use.
 */
const readHasMailAccount = async (
  deps: ToolDiscoveryDeps,
  ctx: ToolReadsContext,
): Promise<boolean> => {
  const accounts = await new AgentAccountModel(
    deps.db,
    deps.userId,
    undefined,
    deps.workspaceId,
  ).query({ agentId: ctx.resolvedAgentId, liveOnly: true });

  return accounts.some((account) => account.kind === 'mail');
};

/**
 * Every other read this send needs, started together. They hit different
 * backends — Postgres rows, the Market's live skill discovery, the device
 * gateway. Connector visibility uses the same installed-plugin snapshot; the
 * reads still start together. Each keeps the degrade-to-empty
 * behavior it had when it ran in sequence; only the plugin list still fails
 * the run, because a run with no plugins is not the same run.
 */
export const startToolReads = (deps: ToolDiscoveryDeps, ctx: ToolReadsContext) => {
  const installedPlugins = started(
    traceDiscoveryStage('installed_plugins', () => deps.pluginModel.query()),
  );
  const installedPluginIds = started(
    installedPlugins.then((plugins) => new Set(plugins.map((plugin) => plugin.identifier))),
  );
  const connectorGateKeeper = started(
    KeyVaultsGateKeeper.initWithEnvKey().catch((err) => {
      log('execAgent: failed to init gatekeeper for connector credentials: %O', err);
      return undefined;
    }),
  );
  const connectorRows = started(
    (async () => resolveConnectorRows(deps, ctx, await connectorGateKeeper))(),
  );
  // Composio resolves every scope row by identifier. The wave's two
  // resolutions cover the whole scope only when nothing carves rows out of
  // them: no share grant, no exact toolset or goal turn, no opt-in cut, and
  // no agent-disabled identifier (which the discoverable read excludes).
  const shareConnectorRowsWithComposio =
    !ctx.shareGate &&
    !ctx.exclusivePluginIds &&
    !ctx.isGoalTurn &&
    !ctx.optedInExtensionIds &&
    !ctx.disabledPluginIds?.length;
  return {
    // The fallbacks sit OUTSIDE `traceDiscoveryStage` on purpose: the wrapper
    // only marks a span errored when its callback throws, so absorbing the
    // failure inside it would report a healthy stage for a failed read.
    agentDocuments: started(
      traceDiscoveryStage('agent_documents', () =>
        deps.agentDocumentsService.hasDocuments(ctx.resolvedAgentId),
      ).catch(() => false), // non-critical
    ),
    attachedFileTypes: started(readAttachedFileTypes(deps, ctx)),
    oversizedFiles: started(readHasOversizedFiles(deps, ctx).catch(() => false)), // non-critical
    // Non-critical, but never silent: a failed read leaves the email tool out
    // of the turn and the agent then behaves as if it owns no mailbox.
    hasMailAccount: started(
      readHasMailAccount(deps, ctx).catch((error) => {
        log('execAgent: failed to read agent mail accounts: %O', error);
        return false;
      }),
    ),
    // A share run reads only the granted Composio connections, and skips the
    // read when nothing is granted.
    composioManifests: started(
      (ctx.shareGrantedExtensionIds?.size === 0
        ? Promise.resolve<LobeToolManifest[]>([])
        : traceDiscoveryStage('composio', () =>
            deps.composioService.getComposioManifests(
              { agentId: ctx.resolvedAgentId, topicId: ctx.topicId },
              {
                identifiers: ctx.shareGrantedExtensionIds
                  ? [...ctx.shareGrantedExtensionIds]
                  : undefined,
                isShareVisitor: !!ctx.shareGate,
                // The wave already read the installed plugins; the legacy
                // Composio mirrors filter from that same read. A shared
                // resolution that did not complete (or failed) resolves to
                // nothing, and Composio reads live as it did before.
                connectors: shareConnectorRowsWithComposio
                  ? connectorRows
                      .then(({ discoverable, discoverableComplete, main }) =>
                        discoverableComplete ? [...main, ...discoverable] : undefined,
                      )
                      .catch(() => undefined)
                  : undefined,
                installedPlugins,
              },
            ),
          )
      ).catch((error) => {
        log('execAgent: failed to fetch composio manifests: %O', error);
        return [] as LobeToolManifest[];
      }),
    ),
    connectors: started(
      readConnectors(deps, ctx, installedPluginIds, connectorRows, connectorGateKeeper),
    ),
    devicePool: started(readDevicePool(deps, ctx)),
    installedPlugins,
    lobehubSkillManifests: started(readLobehubSkillManifests(deps, ctx)),
    projectScope: started(readProjectToolScope(deps, ctx)), // degrades to no project
  };
};

export type ToolReads = ReturnType<typeof startToolReads>;

/** An isolated Channel turn needs the builtin rules, but no owner inventory. */
export const emptyToolReads = (): ToolReads => ({
  agentDocuments: Promise.resolve(false),
  attachedFileTypes: Promise.resolve([]),
  composioManifests: Promise.resolve([]),
  connectors: Promise.resolve({
    connectorGateKeeper: undefined,
    connectors: [],
    connectorsMcp: [],
    connectorTools: [],
    discoverableConnectorManifests: [],
    discoverableConnectorsMcp: [],
    discoverableConnectorTools: [],
    hasEventConnector: false,
  }),
  devicePool: Promise.resolve({ online: [], sleepingCloud: [] }),
  hasMailAccount: Promise.resolve(false),
  installedPlugins: Promise.resolve([]),
  lobehubSkillManifests: Promise.resolve([]),
  oversizedFiles: Promise.resolve(false),
  projectScope: Promise.resolve({ hasKnowledgeBases: false, isCoordinator: false }),
});
