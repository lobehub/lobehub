import { builtinTools, getUnavailableBuiltinToolIds } from '@lobechat/builtin-tools';
import {
  ChannelIdentifier,
  hasCallableMcpEndpoint,
  hasMandatoryApproval,
  humanInterventionMayResolveTo,
  isOptInMcpConnector,
} from '@lobechat/const';
import { isSyncedMcpToolVisibleTo } from '@lobechat/const/mcpApp';
import type { LobeToolManifest } from '@lobechat/context-engine';
import { CHANNEL_CLI_TOOL_APIS } from '@lobechat/prompts';
import {
  getOptedInPluginIds,
  type HeteroHandTarget,
  isHeteroHandToolsMode,
  RequestTrigger,
  TASK_CHANNEL_READ_APIS,
} from '@lobechat/types';
import debug from 'debug';
import { eq } from 'drizzle-orm';

import { AgentModel } from '@/database/models/agent';
import { ConnectorModel } from '@/database/models/connector';
import { ConnectorLinkModel } from '@/database/models/connectorLink';
import { ConnectorToolModel } from '@/database/models/connectorTool';
import { FileModel } from '@/database/models/file';
import { PluginModel } from '@/database/models/plugin';
import { UserModel } from '@/database/models/user';
import { agentOperations, ConnectorToolPermission } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { withRequestConnectorCallers } from '@/server/routers/lambda/_helpers/connectorCallContext';
import { resolveHeteroTopicWorkspace } from '@/server/routers/lambda/aiAgent/guards';
import { resolveRunSettings } from '@/server/services/aiAgent/pipeline/runSettings';
import { createRunFacts } from '@/server/services/aiAgent/runFacts';
import { ComposioService } from '@/server/services/composio';
import { callConnectorToolById } from '@/server/services/connector/exec';
import { createToolDispatchFilter } from '@/server/services/contextReplay/toolDispatch';
import { FileService } from '@/server/services/file';
import { MarketService } from '@/server/services/market';
import { mcpService } from '@/server/services/mcp';
import { ToolExecutionService } from '@/server/services/toolExecution';
import { BuiltinToolsExecutor } from '@/server/services/toolExecution/builtin';
import { listGatedToolIds } from '@/server/services/toolExecution/gatedToolIds';
import { hasServerRuntime } from '@/server/services/toolExecution/serverRuntimes';

import { scoreTool, tokenizeQuery } from './search';

const log = debug('lobe-server:hetero-tool-bridge');

/**
 * Builtins a heterogeneous agent already has natively (shell, files, browser, its own
 * sandbox), or that only make sense inside LobeHub's own runtime (tool activation, asking
 * the user, the page editor, or `lobe-agent`, whose plans, sub-agents and media analysis are
 * anchored to a native run's messages). They stay out of the bridge.
 */
const EXCLUDED_BUILTIN_IDS = new Set([
  // A CLI agent drives artboards with `lh artboard`.
  'builtin-artboard',
  'builtin-browser',
  'claude-code',
  'lobe-activator',
  'lobe-agent',
  // Its former name, like `lobe-skills` below.
  'lobe-browser',
  'lobe-canvas',
  'lobe-cloud-sandbox',
  'lobe-local-system',
  'builtin-page-agent',
  'lobe-remote-device',
  'builtin-skills',
  // The skills tool before its rename; never registered, kept so a stray id stays excluded.
  'lobe-skills',
  'lobe-user-interaction',
]);

/** Core `lobe-local-system` APIs exposed directly to a locked-down Brain-Hand run. */
const HAND_LOCAL_SYSTEM_APIS = new Set([
  'editFile',
  'getCommandOutput',
  'globFiles',
  'grepContent',
  'killCommand',
  'moveFiles',
  'readFile',
  'runCommand',
  'searchFiles',
  'writeFile',
]);

/** Core `lobe-cloud-sandbox` APIs exposed directly to a locked-down Brain-Hand run. */
const HAND_CLOUD_SANDBOX_APIS = new Set([
  'editFile',
  'executeCode',
  'exportFile',
  'getCommandOutput',
  'globFiles',
  'grepContent',
  'killCommand',
  'listFiles',
  'moveFiles',
  'readFile',
  'runCommand',
  'searchFiles',
  'writeFile',
]);

const isAuthorizedHandTool = (
  hand: HeteroHandTarget | undefined,
  identifier: string,
  apiName: string,
): boolean => {
  if (!hand) return false;
  if (hand.mode === 'local-system') {
    return identifier === 'lobe-local-system' && HAND_LOCAL_SYSTEM_APIS.has(apiName);
  }
  if (hand.mode === 'cloud-sandbox') {
    return identifier === 'lobe-cloud-sandbox' && HAND_CLOUD_SANDBOX_APIS.has(apiName);
  }
  return false;
};

const parseHeteroHandTarget = (metadata: unknown): HeteroHandTarget | undefined => {
  const raw = (metadata as Record<string, unknown> | null | undefined)?.heteroHand;
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (!isHeteroHandToolsMode(obj.mode)) return undefined;
  return {
    ...(typeof obj.deviceId === 'string' && obj.deviceId && { deviceId: obj.deviceId }),
    ...(typeof obj.deviceWorkspaceId === 'string' &&
      obj.deviceWorkspaceId && { deviceWorkspaceId: obj.deviceWorkspaceId }),
    ...(typeof obj.localSandbox === 'boolean' && { localSandbox: obj.localSandbox }),
    ...(typeof obj.localSandboxNetwork === 'boolean' && {
      localSandboxNetwork: obj.localSandboxNetwork,
    }),
    mode: obj.mode,
    ...(typeof obj.workingDirectory === 'string' &&
      obj.workingDirectory && { workingDirectory: obj.workingDirectory }),
  };
};

const parseShareVisitor = (
  metadata: unknown,
): { shareId: string; visitorUserId: string } | undefined => {
  const raw = (metadata as Record<string, unknown> | null | undefined)?.agentShareVisitor;
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.shareId !== 'string' || typeof obj.visitorUserId !== 'string') return undefined;
  return { shareId: obj.shareId, visitorUserId: obj.visitorUserId };
};

const DEFAULT_SEARCH_LIMIT = 8;
const MAX_SEARCH_LIMIT = 20;
const MAX_CATEGORY_LISTING = 50;
/**
 * How far up a run tree the bridge looks for the agent the user started. Native runs carry the
 * root down every level, so a shallow cap would leave deep sub-agent chains unbilled; 32 matches
 * the operation-ancestry bound Verify uses (`MAX_OPERATION_ANCESTORS`), and cycles stop earlier.
 */
const MAX_RUN_TREE_DEPTH = 32;

/** The conversation a bridged call acts in; always read from the server, never the client. */
export interface HeteroToolRun {
  agentId: string;
  /** Present on Agent Share visitor runs so sandbox/local-system enforce visitor boundaries. */
  agentShareVisitor?: { shareId: string; visitorUserId: string };
  /**
   * The agent at the root of the run tree, which billed tool work counts toward, as native
   * runs attribute it (`resolveRunRootAgentId`). Absent when the root cannot be established.
   */
  billingAgentId?: string;
  /** The run answers in a Channel, so it may act there with the Channel tool. */
  channel?: boolean;
  /** A run a Task started: it gets the reads of the Channel tool. */
  channelRead?: boolean;
  groupId?: string;
  /** Authoritative Brain-Hand execution target from `agent_operations.metadata.heteroHand`. */
  hand?: HeteroHandTarget;
  /** The user message the run answers. */
  messageId?: string;
  operationId: string;
  taskId?: string;
  threadId?: string;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

export interface HeteroBridgeTool {
  api: string;
  description: string;
  identifier: string;
  parameters?: unknown;
  source: 'builtin' | 'connector';
  title: string;
}

export interface HeteroBridgeCategory {
  apiCount: number;
  description: string;
  identifier: string;
  source: 'builtin' | 'connector';
  title: string;
}

export type HeteroToolSearchResult =
  | { categories: HeteroBridgeCategory[]; kind: 'categories' }
  | { kind: 'tools'; tools: HeteroBridgeTool[]; total: number };

export interface HeteroToolExecResult {
  content: string;
  error?: { message: string; type?: string };
  /** Pictures the tool returned for a model that can see; the producer downloads them. */
  images?: { url: string }[];
  success: boolean;
}

export class HeteroToolBridgeError extends Error {
  constructor(
    message: string,
    readonly code: 'BAD_REQUEST' | 'FORBIDDEN' | 'NOT_FOUND',
  ) {
    super(message);
    this.name = 'HeteroToolBridgeError';
  }
}

/** An approval prompt has no surface in a bridged call yet, so such a tool is not offered. */
const builtinNeedsApproval = (manifest: LobeToolManifest, apiName: string) => {
  const api = manifest.api.find((item) => item.name === apiName) as
    { humanIntervention?: unknown } | undefined;
  return humanInterventionMayResolveTo(
    api?.humanIntervention ?? (manifest as { humanIntervention?: unknown }).humanIntervention,
    ['required', 'always'],
  );
};

/**
 * How a catalog entry executes, as native runs dispatch it: a builtin's server runtime, a
 * connector's MCP endpoint, or — for apps connected without an endpoint — Composio or a LobeHub
 * Skill through the builtin executor's `source` routing.
 */
type CatalogExecution = 'builtin' | 'composio' | 'lobehubSkill' | 'mcp';

interface ConnectorCatalogEntry {
  connectorIdentifier: string;
  description: string;
  execution: CatalogExecution;
  identifier: string;
  /** The manifest a builtin-executor call (builtin, Composio, LobeHub Skill) runs with. */
  manifest?: LobeToolManifest;
  title: string;
  tools: { description: string; name: string; parameters?: unknown }[];
}

/**
 * Lets a heterogeneous agent (Claude Code, …) use the LobeHub tools a native run of the same
 * agent gets, through two MCP tools instead of hundreds: `search` finds tools with their
 * schemas, `exec` runs one. Both work only on the conversation of a running operation, and
 * both apply the per-agent tool policy native dispatch applies (`createToolDispatchFilter`).
 */
export class HeteroToolBridge {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly run: HeteroToolRun,
    private readonly options: { marketAccessToken?: string } = {},
  ) {}

  /**
   * Resolve the agent and topic of a running operation the user owns. A desktop runs its
   * agent without a server operation row; only a full user session may then name the
   * conversation itself (`unrecordedRun`), which the tool policy re-checks it may use. Its
   * workspace is the topic's, checked against the user's membership, never the client's claim.
   */
  static resolveRun = async (
    db: LobeChatDatabase,
    params: {
      operationId: string;
      unrecordedRun?: { agentId: string; topicId?: string };
      userId: string;
    },
  ): Promise<HeteroToolRun> => {
    const [operation] = await db
      .select({
        agentId: agentOperations.agentId,
        appContext: agentOperations.appContext,
        groupId: agentOperations.chatGroupId,
        metadata: agentOperations.metadata,
        parentOperationId: agentOperations.parentOperationId,
        status: agentOperations.status,
        taskId: agentOperations.taskId,
        threadId: agentOperations.threadId,
        topicId: agentOperations.topicId,
        trigger: agentOperations.trigger,
        userId: agentOperations.userId,
        workspaceId: agentOperations.workspaceId,
      })
      .from(agentOperations)
      .where(eq(agentOperations.id, params.operationId))
      .limit(1);

    if (!operation && params.unrecordedRun) {
      const { topicId } = params.unrecordedRun;
      // No `billingAgentId`: the agent here is the caller's claim, and spend attribution decides
      // an agent's budget, so it must come from server state (an operation row) or not at all.
      return {
        ...params.unrecordedRun,
        operationId: params.operationId,
        userId: params.userId,
        workspaceId: topicId
          ? await resolveHeteroTopicWorkspace({ db, topicId, userId: params.userId })
          : undefined,
      };
    }
    if (!operation || operation.userId !== params.userId)
      throw new HeteroToolBridgeError('Operation not found', 'NOT_FOUND');
    if (operation.status !== 'running')
      throw new HeteroToolBridgeError('Operation has already ended', 'FORBIDDEN');
    // An IM message may come from someone other than the bot's owner. Native tools check that
    // sender (`botContext`); the operation row does not record it, so nothing runs here.
    if (operation.trigger === RequestTrigger.Bot)
      throw new HeteroToolBridgeError(
        'LobeHub tools are not available in bot conversations yet',
        'FORBIDDEN',
      );
    // An eval attempt may only touch its own isolated memory and frozen connectors, which a
    // bridged call cannot reach; it must not fall back to the user's real ones.
    if (operation.trigger === RequestTrigger.Eval)
      throw new HeteroToolBridgeError('LobeHub tools are not available in eval runs', 'FORBIDDEN');
    if (!operation.agentId)
      throw new HeteroToolBridgeError('Operation has no agent to run tools for', 'FORBIDDEN');

    return {
      agentId: operation.agentId,
      agentShareVisitor: parseShareVisitor(operation.metadata),
      billingAgentId: operation.parentOperationId
        ? await resolveRootAgentId(db, {
            parentOperationId: operation.parentOperationId,
            topicId: operation.topicId,
            userId: params.userId,
          })
        : operation.agentId,
      channel: operation.trigger === 'channel',
      channelRead: !!operation.taskId && operation.trigger === RequestTrigger.Task,
      groupId: operation.groupId ?? undefined,
      hand: parseHeteroHandTarget(operation.metadata),
      messageId: operation.appContext?.sourceMessageId,
      operationId: params.operationId,
      taskId: operation.taskId ?? undefined,
      threadId: operation.threadId ?? undefined,
      topicId: operation.topicId ?? undefined,
      userId: params.userId,
      workspaceId: operation.workspaceId ?? undefined,
    };
  };

  search = async (input: {
    category?: string;
    limit?: number;
    query?: string;
  }): Promise<HeteroToolSearchResult> => {
    const catalog = await this.loadCatalog();
    const query = input.query?.trim() ?? '';

    if (!query && !input.category) {
      return {
        categories: catalog.map(({ apiCount, description, identifier, source, title }) => ({
          apiCount,
          description,
          identifier,
          source,
          title,
        })),
        kind: 'categories',
      };
    }

    const scoped = input.category
      ? catalog.filter((entry) => entry.identifier === input.category)
      : catalog;
    if (input.category && scoped.length === 0) {
      throw new HeteroToolBridgeError(
        `Unknown category "${input.category}". Search without a query to list categories.`,
        'NOT_FOUND',
      );
    }
    const all = scoped.flatMap((entry) => entry.tools);

    if (!query) {
      return { kind: 'tools', tools: all.slice(0, MAX_CATEGORY_LISTING), total: all.length };
    }

    const tokens = tokenizeQuery(query);
    const ranked = all
      .map((tool) => ({ score: scoreTool(tool, query, tokens), tool }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score);
    const limit = Math.min(Math.max(input.limit ?? DEFAULT_SEARCH_LIMIT, 1), MAX_SEARCH_LIMIT);
    return {
      kind: 'tools',
      tools: ranked.slice(0, limit).map(({ tool }) => tool),
      total: ranked.length,
    };
  };

  exec = async (input: {
    api: string;
    arguments?: Record<string, unknown>;
    identifier: string;
  }): Promise<HeteroToolExecResult> => {
    const args = input.arguments ?? {};
    const builtin = builtinTools.find((tool) => tool.identifier === input.identifier);
    if (builtin) return this.execBuiltin(builtin.manifest as LobeToolManifest, input.api, args);

    const connectors = await this.loadConnectorCatalog();
    const connector = connectors.find((entry) => entry.identifier === input.identifier);
    if (!connector) {
      throw new HeteroToolBridgeError(
        `Tool "${input.identifier}" is not available in this conversation. Use lobehub_search to find tools.`,
        'NOT_FOUND',
      );
    }
    if (!connector.tools.some((tool) => tool.name === input.api)) {
      throw new HeteroToolBridgeError(
        `"${input.identifier}" has no callable API "${input.api}". Use lobehub_search with category "${input.identifier}" to list its APIs.`,
        'NOT_FOUND',
      );
    }

    // Apps connected without an MCP endpoint run where native runs send them.
    if (connector.execution !== 'mcp') {
      return this.runThroughExecutor(connector.manifest!, input.api, args, connector.execution);
    }

    const ctx = await this.connectorContext();
    try {
      const result = (await callConnectorToolById(
        {
          agentId: this.run.agentId,
          args: JSON.stringify(args),
          identifier: input.identifier,
          toolName: input.api,
          topicId: this.run.topicId,
        },
        ctx,
      )) as { content?: unknown; error?: { message?: string; type?: string }; success?: boolean };
      return toExecResult(result);
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      return { content: message, error: { message }, success: false };
    }
  };

  // ── builtin ────────────────────────────────────────────────────────────

  private execBuiltin = async (
    manifest: LobeToolManifest,
    apiName: string,
    args: Record<string, unknown>,
  ): Promise<HeteroToolExecResult> => {
    // Brain-Hand runs are explicitly authorized by `agent_operations.metadata.heteroHand`
    // to call the core Hand APIs directly; Claude Code's own permission layer gates user
    // approval and the underlying runtime (`localSystem` / `cloudSandbox`) enforces device
    // authorization, cwd scoping, and visitor boundaries.
    if (isAuthorizedHandTool(this.run.hand, manifest.identifier, apiName)) {
      return this.runThroughExecutor(manifest, apiName, args, 'builtin');
    }

    const allowed = await this.loadBuiltinCatalog();
    const entry = allowed.find((item) => item.identifier === manifest.identifier);
    if (!entry) {
      throw new HeteroToolBridgeError(
        `Tool "${manifest.identifier}" is not available in this conversation.`,
        'FORBIDDEN',
      );
    }
    if (!entry.tools.some((tool) => tool.name === apiName)) {
      throw new HeteroToolBridgeError(
        builtinNeedsApproval(manifest, apiName)
          ? `"${manifest.identifier}.${apiName}" needs the user's approval, which LobeHub tools called from this agent cannot ask for yet.`
          : `"${manifest.identifier}" has no callable API "${apiName}". Use lobehub_search with category "${manifest.identifier}" to list its APIs.`,
        builtinNeedsApproval(manifest, apiName) ? 'FORBIDDEN' : 'NOT_FOUND',
      );
    }

    return this.runThroughExecutor(manifest, apiName, args, 'builtin');
  };

  /**
   * Run a call through `ToolExecutionService`, as native dispatch does: the builtin executor
   * routes by `source` (server runtime, Composio, LobeHub Skill), and the call carries the
   * agent's visibility, which keeps a public agent's run out of the caller's private
   * knowledge and documents.
   */
  private runThroughExecutor = async (
    manifest: LobeToolManifest,
    apiName: string,
    args: Record<string, unknown>,
    source: Exclude<CatalogExecution, 'mcp'>,
  ): Promise<HeteroToolExecResult> => {
    const service = new ToolExecutionService({
      builtinToolsExecutor: new BuiltinToolsExecutor(this.db, this.run.userId),
      mcpService,
    });
    const [{ answersSomeoneElse, visibility: agentVisibility }, { chatConfig }] = await Promise.all(
      [this.getAgentAccess(), this.getToolSettings()],
    );
    const hand = this.run.hand;
    const isLocalHand = hand?.mode === 'local-system';
    const result = await service.executeTool(
      {
        apiName,
        arguments: JSON.stringify(args),
        id: `hetero-bridge-${crypto.randomUUID()}`,
        identifier: manifest.identifier,
        source,
        type: 'builtin',
      } as any,
      {
        ...(isLocalHand && hand.deviceId
          ? {
              activeDeviceId: hand.deviceId,
              activeDeviceScope: hand.deviceWorkspaceId ? 'workspace' : 'personal',
              ...(hand.localSandbox !== undefined && { localSandbox: hand.localSandbox }),
              ...(hand.localSandboxNetwork !== undefined && {
                localSandboxNetwork: hand.localSandboxNetwork,
              }),
              ...(hand.workingDirectory && { workingDirectory: hand.workingDirectory }),
            }
          : {}),
        agentId: this.run.agentId,
        ...(this.run.agentShareVisitor && {
          agentShareVisitor: { ...this.run.agentShareVisitor, agentId: this.run.agentId },
        }),
        // Unresolvable reads as `null`, as native dispatch passes it.
        agentVisibility,
        ...(answersSomeoneElse && { answersSomeoneElse }),
        billingAgentId: this.run.billingAgentId,
        groupId: this.run.groupId,
        memoryToolPermission: chatConfig?.memory?.toolPermission,
        messageId: this.run.messageId,
        operationId: this.run.operationId,
        serverDB: this.db,
        taskId: this.run.taskId,
        threadId: this.run.threadId,
        toolManifestMap: { [manifest.identifier]: manifest },
        topicId: this.run.topicId,
        userId: this.run.userId,
        workspaceId: this.run.workspaceId,
      },
    );
    return this.resolveExecResultImages(toExecResult(result), result.state);
  };

  /**
   * Remote Brain nodes cannot fetch cookie-authenticated `/f/<fileId>` proxy URLs.
   * Resolve relative image URLs produced by `readFile` (local-system or cloud-sandbox)
   * into direct signed storage URLs using the run's FileService.
   */
  private resolveExecResultImages = async (
    execResult: HeteroToolExecResult,
    state: unknown,
  ): Promise<HeteroToolExecResult> => {
    const rawImages = (state as { images?: unknown } | null | undefined)?.images;
    if (!execResult.success || !Array.isArray(rawImages) || rawImages.length === 0) {
      return execResult;
    }
    const needsSigning = rawImages.some(
      (img: { url?: unknown } | null) =>
        typeof img?.url === 'string' && !/^https?:\/\//i.test(img.url),
    );
    if (!needsSigning) return execResult;

    try {
      const fileModel = new FileModel(this.db, this.run.userId, this.run.workspaceId);
      const fileService = new FileService(this.db, this.run.userId, this.run.workspaceId);
      const resolved = await Promise.all(
        rawImages.map(
          async (img: { fileId?: unknown; url?: unknown } | null): Promise<{ url: string }[]> => {
            const url = typeof img?.url === 'string' ? img.url : '';
            if (!url) return [];
            if (/^https?:\/\//i.test(url)) return [{ url }];
            const fileId = typeof img?.fileId === 'string' ? img.fileId : undefined;
            if (fileId) {
              const row = await fileModel.findById(fileId).catch(() => undefined);
              if (row?.url) {
                const signed = await fileService.getFullFileUrl(row.url).catch(() => '');
                if (signed) return [{ url: signed }];
              }
            }
            const signed = await fileService.getFullFileUrl(url).catch(() => '');
            return signed ? [{ url: signed }] : [{ url }];
          },
        ),
      );
      const images = resolved.flat();
      return { ...execResult, ...(images.length > 0 && { images }) };
    } catch (error) {
      log('failed to sign tool result image URLs: %O', error);
      return execResult;
    }
  };

  private toolSettings?: ReturnType<HeteroToolBridge['readToolSettings']>;

  private getToolSettings = () => (this.toolSettings ??= this.readToolSettings());

  /**
   * What the agent's and the user's settings turn off, as native discovery applies them: memory,
   * web search, uninstalled builtins and tools behind a feature flag.
   */
  private async readToolSettings() {
    const { agentId, userId, workspaceId } = this.run;
    const [policy, gatedToolIds] = await Promise.all([
      new AgentModel(this.db, userId, workspaceId).getAgentToolPolicy(agentId),
      listGatedToolIds({ userId, workspaceId }),
    ]);
    const chatConfig = policy?.chatConfig;
    const { globalMemoryEnabled, uninstalledBuiltinIds } = await resolveRunSettings({
      agentConfig: { chatConfig } as Parameters<typeof resolveRunSettings>[0]['agentConfig'],
      runFacts: createRunFacts({ db: this.db, userId, workspaceId }),
      workspaceId,
    });
    const optedInIds = getOptedInPluginIds(policy?.plugins ?? undefined);
    return {
      agentCreatedAt: policy?.createdAt,
      chatConfig,
      disabledIds: new Set([
        ...gatedToolIds,
        ...getUnavailableBuiltinToolIds(optedInIds, chatConfig, uninstalledBuiltinIds, optedInIds),
        ...(globalMemoryEnabled ? [] : ['lobe-user-memory']),
        ...(chatConfig?.searchMode === 'off' ? ['lobe-web-browsing'] : []),
      ]),
      /** What the agent turned on: a user-defined MCP is listed only from here. */
      optedInIds: new Set(optedInIds),
    };
  }

  private agentAccess?: Promise<{
    answersSomeoneElse: boolean;
    visibility: 'private' | 'public' | null;
  }>;

  /** How the run reads its agent, resolved like `ServerToolTransport.resolveAgentAccess`. */
  private getAgentAccess = () => {
    this.agentAccess ??= (async () => {
      const agentModel = new AgentModel(this.db, this.run.userId, this.run.workspaceId);
      const { agentId, agentShareVisitor, topicId } = this.run;
      try {
        if (agentShareVisitor)
          return {
            answersSomeoneElse: false,
            visibility: await agentModel.getAgentVisibility(agentId),
          };
        return await agentModel.getRunAgentAccess(agentId, topicId);
      } catch (error) {
        log('failed to resolve agent visibility: %O', error);
        return { answersSomeoneElse: false, visibility: null };
      }
    })();
    return this.agentAccess;
  };

  // ── catalog ────────────────────────────────────────────────────────────

  private catalog?: Promise<(HeteroBridgeCategory & { tools: HeteroBridgeTool[] })[]>;

  private loadCatalog = () => {
    this.catalog ??= (async () => {
      const [builtins, connectors] = await Promise.all([
        this.loadBuiltinCatalog(),
        this.loadConnectorCatalog().catch((error) => {
          log('connector catalog failed: %O', error);
          return [];
        }),
      ]);
      return [...builtins, ...connectors].map((entry) => ({
        apiCount: entry.tools.length,
        description: entry.description,
        identifier: entry.identifier,
        source: (entry.execution === 'builtin' ? 'builtin' : 'connector') as
          'builtin' | 'connector',
        title: entry.title,
        tools: entry.tools.map((tool) => ({
          api: tool.name,
          description: tool.description,
          identifier: entry.identifier,
          parameters: tool.parameters,
          source: (entry.execution === 'builtin' ? 'builtin' : 'connector') as
            'builtin' | 'connector',
          title: entry.title,
        })),
      }));
    })();
    return this.catalog;
  };

  private dispatchFilter?: ReturnType<typeof createToolDispatchFilter>;

  private getDispatchFilter = () => {
    this.dispatchFilter ??= createToolDispatchFilter({
      agentId: this.run.agentId,
      db: this.db,
      // The run brings it, whatever tools the agent is limited to, as a native Channel run does.
      ...((this.run.channel || this.run.channelRead) && { grantedToolIds: [ChannelIdentifier] }),
      includeShareVisitor: true,
      topicId: this.run.topicId,
      userId: this.run.userId,
      workspaceId: this.run.workspaceId,
    });
    return this.dispatchFilter;
  };

  private builtinCatalog?: Promise<ConnectorCatalogEntry[]>;

  private loadBuiltinCatalog = () => {
    this.builtinCatalog ??= (async () => {
      const channelApis: ReadonlySet<string> = this.run.channelRead
        ? new Set(TASK_CHANNEL_READ_APIS)
        : CHANNEL_CLI_TOOL_APIS;
      const [allowed, { disabledIds }] = await Promise.all([
        this.getDispatchFilter(),
        this.getToolSettings(),
      ]);
      return builtinTools
        .filter(
          (tool) =>
            // Undiscoverable builtins belong to LobeHub's own runs (self-review, goal supervisor,
            // verifier, …), which inject them explicitly; no agent picks them up by itself. A Channel
            // run gets the Channel tool that way, so here it is listed for one, and so are its reads
            // for a Task run.
            (tool.discoverable !== false ||
              ((this.run.channel || this.run.channelRead) &&
                tool.identifier === ChannelIdentifier)) &&
            !EXCLUDED_BUILTIN_IDS.has(tool.identifier) &&
            !disabledIds.has(tool.identifier) &&
            hasServerRuntime(tool.identifier),
        )
        .map((tool) => {
          const manifest = (
            this.run.channelRead && tool.identifier === ChannelIdentifier
              ? (tool.resolveManifest?.({ channelReadOnly: true }) ?? tool.manifest)
              : tool.manifest
          ) as LobeToolManifest;
          return {
            connectorIdentifier: tool.identifier,
            description: tool.description ?? manifest.meta?.description ?? '',
            execution: 'builtin' as const,
            identifier: tool.identifier,
            manifest,
            title: tool.title ?? manifest.meta?.title ?? tool.identifier,
            tools: manifest.api
              .filter(
                (api) =>
                  !builtinNeedsApproval(manifest, api.name) &&
                  // What the run's own Channel guide explains; it names no other API.
                  (tool.identifier !== ChannelIdentifier || channelApis.has(api.name)) &&
                  allowed({ apiName: api.name, identifier: tool.identifier, manifest }),
              )
              .map((api) => ({
                description: api.description,
                name: api.name,
                parameters: api.parameters,
              })),
          };
        })
        .filter((entry) => entry.tools.length > 0);
    })();
    return this.builtinCatalog;
  };

  private connectorCatalog?: Promise<ConnectorCatalogEntry[]>;

  private loadConnectorCatalog = () => {
    this.connectorCatalog ??= (async () => {
      const ctx = await this.connectorContext();
      if (!(await ctx.agentModel.existsById(this.run.agentId))) return [];
      const [rows, allowed, { agentCreatedAt, optedInIds }] = await Promise.all([
        ctx.connectorModel.resolveToolSets({
          agentId: this.run.agentId,
          topicId: this.run.topicId,
        }),
        this.getDispatchFilter(),
        this.getToolSettings(),
      ]);
      // Only a connector with a real MCP endpoint runs over MCP; an app connected without one
      // (Composio, LobeHub Skills) is listed from its own source below, as native discovery does.
      const connectors = rows.filter(
        (row) =>
          row.isEnabled &&
          row.status !== 'error' &&
          row.status !== 'pending_oauth' &&
          hasCallableMcpEndpoint(row) &&
          // A user-defined MCP is off until the agent turns it on, as in native discovery.
          (!isOptInMcpConnector(row, agentCreatedAt) || optedInIds.has(row.identifier)),
      );
      const tools = await ctx.connectorToolModel.queryAllByConnectorIds(
        connectors.map((row) => row.id),
      );

      const mcpEntries: ConnectorCatalogEntry[] = connectors
        .filter((row) => allowed({ apiName: '', identifier: row.identifier }))
        .map((row) => ({
          connectorIdentifier: row.identifier,
          description: (row.metadata as { description?: string } | null)?.description ?? '',
          execution: 'mcp' as const,
          identifier: row.toolIdentifier,
          title: row.name ?? row.identifier,
          tools: tools
            .filter(
              (tool) =>
                tool.userConnectorId === row.id &&
                tool.permission === ConnectorToolPermission.auto &&
                !hasMandatoryApproval(tool.metadata) &&
                isSyncedMcpToolVisibleTo(tool, 'model'),
            )
            .map((tool) => ({
              description: tool.description ?? tool.displayName ?? tool.toolName,
              name: tool.toolName,
              parameters: tool.inputSchema ?? undefined,
            })),
        }));

      const [composio, skills] = await Promise.all([
        this.readComposioManifests(),
        this.readLobehubSkillManifests(),
      ]);
      const manifests = [
        ...composio.map((manifest) => ({ execution: 'composio' as const, manifest })),
        ...skills.map((manifest) => ({ execution: 'lobehubSkill' as const, manifest })),
      ].filter(({ manifest }) => !mcpEntries.some((e) => e.identifier === manifest.identifier));
      const permitted = await this.readStoredToolPermissions(
        ctx,
        manifests.map(({ manifest }) => manifest.identifier),
      );
      const manifestEntries = manifests.map(({ execution, manifest }) => ({
        connectorIdentifier: manifest.identifier,
        description: manifest.meta?.description ?? '',
        execution,
        identifier: manifest.identifier,
        manifest,
        title: manifest.meta?.title ?? manifest.identifier,
        tools: manifest.api
          .filter(
            (api) =>
              !builtinNeedsApproval(manifest, api.name) &&
              permitted(manifest.identifier, api.name) &&
              allowed({ apiName: api.name, identifier: manifest.identifier, manifest }),
          )
          .map((api) => ({
            description: api.description,
            name: api.name,
            parameters: api.parameters,
          })),
      }));

      return [...mcpEntries, ...manifestEntries].filter((entry) => entry.tools.length > 0);
    })();
    return this.connectorCatalog;
  };

  /**
   * The user's stored per-tool permissions for apps listed from a manifest (Composio, LobeHub
   * Skills). Those manifests do not carry them; native discovery patches them in
   * (`patchConnectorPermissions`), turning `needs_approval` into an approval. The bridge cannot
   * ask for approval yet, so only `auto` tools without a mandatory approval pass. A tool with no
   * stored row keeps its manifest's own policy, as native discovery leaves it.
   */
  private readStoredToolPermissions = async (
    ctx: Awaited<ReturnType<typeof buildConnectorContext>>,
    identifiers: string[],
  ): Promise<(identifier: string, apiName: string) => boolean> => {
    if (identifiers.length === 0) return () => true;
    const rows = await ctx.connectorModel.resolveByIdentifiers(identifiers, {
      agentId: this.run.agentId,
      topicId: this.run.topicId,
    });
    // One query for every row's tools, not one per connector.
    const tools = await ctx.connectorToolModel.queryAllByConnectorIds(rows.map((row) => row.id));
    const byIdentifier = new Map<string, Map<string, boolean>>(
      rows.map((row) => [
        row.identifier,
        new Map(
          tools
            .filter((tool) => tool.userConnectorId === row.id)
            .map((tool) => [
              tool.toolName,
              tool.permission === ConnectorToolPermission.auto &&
                !hasMandatoryApproval(tool.metadata),
            ]),
        ),
      ]),
    );
    return (identifier, apiName) => byIdentifier.get(identifier)?.get(apiName) ?? true;
  };

  /** The Composio apps the run's agent may use, as native discovery reads them. */
  private readComposioManifests = () =>
    new ComposioService({
      db: this.db,
      userId: this.run.userId,
      workspaceId: this.run.workspaceId,
    })
      .getComposioManifests({ agentId: this.run.agentId, topicId: this.run.topicId })
      .catch((error) => {
        log('composio manifests failed: %O', error);
        return [] as LobeToolManifest[];
      });

  /** The user's connected LobeHub Skills (GitHub, …), as native discovery reads them. */
  private readLobehubSkillManifests = async (): Promise<LobeToolManifest[]> => {
    try {
      const settings = await new UserModel(this.db, this.run.userId).getUserSettings();
      const market = new MarketService({
        accessToken: (settings?.market as { accessToken?: string } | undefined)?.accessToken,
        userInfo: { userId: this.run.userId },
      });
      return await market.getLobehubSkillManifests({
        isShareVisitor: !!this.run.agentShareVisitor,
      });
    } catch (error) {
      log('lobehub skill manifests failed: %O', error);
      return [];
    }
  };

  private connectorCtx?: Promise<ReturnType<typeof buildConnectorContext>>;

  private connectorContext = () => {
    this.connectorCtx ??= (async () => {
      const gateKeeper = await KeyVaultsGateKeeper.initWithEnvKey();
      return buildConnectorContext(this.db, this.run, gateKeeper, this.options.marketAccessToken);
    })();
    return this.connectorCtx;
  };
}

/**
 * The agent of a child run's root operation, as `createOperation` resolves a child's
 * `rootAgentId`: only through parents run by the same user on the same topic, since a
 * sub-agent or group member always runs on its spawner's topic. A missing or foreign parent,
 * a cycle or a tree deeper than `MAX_RUN_TREE_DEPTH` leaves the root unknown rather than guessed.
 */
const resolveRootAgentId = async (
  db: LobeChatDatabase,
  child: { parentOperationId: string; topicId: string | null; userId: string },
): Promise<string | undefined> => {
  const seen = new Set<string>();
  let parentId: string | null = child.parentOperationId;
  while (parentId && !seen.has(parentId) && seen.size < MAX_RUN_TREE_DEPTH) {
    seen.add(parentId);
    const [parent] = await db
      .select({
        agentId: agentOperations.agentId,
        parentOperationId: agentOperations.parentOperationId,
        topicId: agentOperations.topicId,
        userId: agentOperations.userId,
      })
      .from(agentOperations)
      .where(eq(agentOperations.id, parentId))
      .limit(1);
    if (!parent || parent.userId !== child.userId || parent.topicId !== child.topicId) {
      log('run tree parent %s is not this run’s spawner; no billing agent', parentId);
      return undefined;
    }
    if (!parent.parentOperationId) return parent.agentId ?? undefined;
    parentId = parent.parentOperationId;
  }
  return undefined;
};

/** What a connector call of the run resolves with, as the `connector` routes build it. */
const buildConnectorContext = (
  db: LobeChatDatabase,
  { userId, workspaceId }: HeteroToolRun,
  gateKeeper: Awaited<ReturnType<typeof KeyVaultsGateKeeper.initWithEnvKey>>,
  marketAccessToken?: string,
) =>
  withRequestConnectorCallers({
    agentModel: new AgentModel(db, userId, workspaceId),
    connectorLinkModel: new ConnectorLinkModel(db, userId, workspaceId, gateKeeper),
    connectorModel: new ConnectorModel(db, userId, workspaceId, gateKeeper),
    // A private agent's run may resolve its owner's personal connector, whose tool rows live
    // in the personal scope.
    connectorToolModel: new ConnectorToolModel(db, userId, workspaceId, { agentRun: true }),
    marketAccessToken,
    pluginModel: new PluginModel(db, userId, workspaceId),
    serverDB: db,
    userId,
    workspaceId,
  });

/** `state.images`, where a tool puts what the context engine shows a vision model. */
const toResultImages = (state: unknown): { url: string }[] => {
  const images = (state as { images?: unknown } | null | undefined)?.images;
  if (!Array.isArray(images)) return [];
  return images.flatMap((image: { url?: unknown } | null) =>
    typeof image?.url === 'string' && image.url ? { url: image.url } : [],
  );
};

const toExecResult = (result: {
  content?: unknown;
  error?: { message?: string; type?: string } | unknown;
  state?: unknown;
  success?: boolean;
}): HeteroToolExecResult => {
  const content =
    typeof result.content === 'string' ? result.content : JSON.stringify(result.content ?? '');
  if (result.success === false) {
    const error = result.error as { message?: string; type?: string } | undefined;
    return {
      content,
      error: { message: error?.message ?? content, type: error?.type },
      success: false,
    };
  }
  const images = toResultImages(result.state);
  return { content, ...(images.length > 0 && { images }), success: true };
};
