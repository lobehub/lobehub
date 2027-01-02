import {
  AgentManagementIdentifier,
  type CallAgentParams,
  type CreateAgentParams,
  type DeleteAgentParams,
  type DuplicateAgentParams,
  type GetAgentDetailParams,
  type InstallPluginParams,
  type SearchAgentParams,
  type SearchMarketToolsParams,
  type UpdateAgentParams,
  type UpdatePromptParams,
} from '@lobechat/builtin-tool-agent-management';
import { buildBackgroundSubAgentReceipt } from '@lobechat/builtin-tool-lobe-agent';
import { isOnDemandBuiltinTool } from '@lobechat/builtin-tools';
import { isHeterogeneousAgentModelId } from '@lobechat/const';
import { agentIdentityLines, searchAgentsResultsPrompt } from '@lobechat/prompts';
import {
  agentDisplayName,
  type HeterogeneousProviderConfig,
  parseAgentProfileArgument,
  parsePluginEntry,
  setBuiltinPluginMode,
  upsertConnectorEnabled,
} from '@lobechat/types';
import debug from 'debug';

import { serverDBEnv } from '@/config/db';
import { AgentModel } from '@/database/models/agent';
import { ConnectorModel } from '@/database/models/connector';
import { PluginModel } from '@/database/models/plugin';
import { getResourceConfigAccess } from '@/server/routers/lambda/_helpers/resourceConfigGuard';
import { AgentService } from '@/server/services/agent';
import { toolAgentCreator } from '@/server/services/agent/creator';
import {
  installMarketplaceMcpConnector,
  type MarketMcpManifest,
  type MarketplaceInstallOptions,
} from '@/server/services/connector/marketplaceInstall';
import { DiscoverService } from '@/server/services/discover';
import { FileService } from '@/server/services/file';
import { canPerformResourceAction, getResourceMeta } from '@/server/services/resourcePermission';

import { type ToolExecutionContext, type ToolExecutionResult } from '../types';
import { announceAgentWrites } from './announceAgentWrites';
import { startBackgroundSubAgent } from './backgroundSubAgent';
import { searchMarketTools } from './marketToolSearch';
import {
  NEXT_RUN_NOTE,
  resolveOrInstallMarketPlugin,
  unresolvablePluginResult,
} from './pluginResolution';
import { type ServerRuntimeRegistration } from './types';

const handleError = (error: unknown, message: string): ToolExecutionResult => {
  const err = error as Error;
  return { content: `${message}: ${err.message}`, success: false };
};

const noPermissionResult = (action: string, agentId: string): ToolExecutionResult => {
  const message = `No permission to ${action} agent "${agentId}".`;
  return { content: message, error: { message, type: 'Forbidden' }, success: false };
};

/** Max results per searchAgent call (mirrored in the tool manifest: "max: 20") */
const MAX_SEARCH_AGENT_LIMIT = 20;

const log = debug('lobe-server:agent-management-runtime');

export const agentManagementRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    if (!context.userId || !context.serverDB) {
      throw new Error('userId and serverDB are required for Agent Management execution');
    }

    const agentModel = new AgentModel(context.serverDB, context.userId, context.workspaceId);
    const agentService = new AgentService(context.serverDB, context.userId, context.workspaceId);
    const pluginModel = new PluginModel(context.serverDB, context.userId, context.workspaceId);
    const connectorModel = new ConnectorModel(
      context.serverDB,
      context.userId,
      context.workspaceId,
    );
    // Same identity requirement as the Agent Builder runtime: built without an
    // identity, DiscoverService sends no credentials and every market read fails
    // as `unauthorized`.
    const discoverService = new DiscoverService({
      userInfo: { userId: context.userId, workspaceId: context.workspaceId },
    });
    const installScope = {
      serverDB: context.serverDB,
      userId: context.userId,
      workspaceId: context.workspaceId,
    };
    /**
     * Prompts, tools and other config are edit-level, the same as the agent
     * settings page: `full` for members who may edit the agent, `profile` for
     * those who may only use or view it. Outside a workspace it is `full`.
     */
    const getConfigAccess = (agentId: string) =>
      getResourceConfigAccess(
        { db: context.serverDB!, userId: context.userId!, workspaceId: context.workspaceId },
        'agent',
        agentId,
      );

    /**
     * Same rule as deleting an agent from the agent list: its creator or the
     * workspace owner. `undefined` when the agent is not in this workspace.
     */
    const canDeleteAgent = async (agentId: string): Promise<boolean | undefined> => {
      if (!context.workspaceId) return true;
      const meta = await getResourceMeta(context.serverDB!, 'agent', agentId);
      if (!meta || meta.workspaceId !== context.workspaceId) return undefined;
      return canPerformResourceAction({
        action: 'delete',
        db: context.serverDB!,
        meta,
        resourceId: agentId,
        resourceType: 'agent',
        userId: context.userId!,
        workspaceId: context.workspaceId,
      });
    };

    const installMarketplaceConnector = (
      identifier: string,
      manifest: MarketMcpManifest,
      options?: MarketplaceInstallOptions,
    ) => installMarketplaceMcpConnector(installScope, identifier, manifest, options);

    const runtime = {
      callAgent: async (
        params: CallAgentParams,
        ctx: ToolExecutionContext,
      ): Promise<ToolExecutionResult> => {
        const { agentId, instruction } = params;

        if (ctx.isSubAgent) {
          return {
            content: 'Agent calls cannot be triggered from within another sub-agent.',
            error: {
              code: 'NESTED_AGENT_CALL_NOT_ALLOWED',
              message: 'Agent calls cannot be triggered from within another sub-agent.',
            },
            success: false,
          };
        }

        if (!ctx.subAgent) {
          return {
            content: 'Agent execution is not available in this runtime.',
            error: { code: 'AGENT_CALL_UNAVAILABLE' },
            success: false,
          };
        }

        if (!instruction || typeof instruction !== 'string') {
          return {
            content: 'instruction is required.',
            error: { code: 'INVALID_ARGUMENTS', message: 'instruction is required.' },
            success: false,
          };
        }

        const background = params.runInBackground === true;

        // The target's name titles its thread and, for a background call, is who
        // the reply is delivered as.
        const targetTitle = (await agentModel.getAgentConfigById(agentId))?.title;

        const runner = ctx.subAgent;
        const startRun = () =>
          runner.run({
            agentId,
            background,
            description: targetTitle || `Call agent ${agentId}`,
            instruction,
            timeout: 1_800_000,
          });

        let runResult: Awaited<ReturnType<typeof startRun>>;
        if (background) {
          const outcome = await startBackgroundSubAgent({
            db: context.serverDB!,
            groupId: ctx.groupId,
            retryHint: 'Call callAgent again without runInBackground to wait for the reply.',
            start: startRun,
            threadId: ctx.threadId,
            topicId: ctx.topicId,
            userId: context.userId!,
            workspaceId: context.workspaceId,
          });
          if ('refusal' in outcome) {
            return {
              content: outcome.refusal.message,
              error: { code: outcome.refusal.code, message: outcome.refusal.message },
              success: false,
            };
          }
          runResult = outcome.result;
        } else {
          runResult = await startRun();
        }
        const { started, error, subOperationId, threadId, toolMessageId } = runResult;

        if (!started) {
          const detail = error ? `: ${error}` : '.';
          const message = `Agent "${agentId}" failed to start${detail}`;
          return {
            content: message,
            error: { code: 'AGENT_CALL_START_FAILED', message },
            success: false,
          };
        }

        // Detached: the receipt is the whole tool result; the reply arrives later
        // as a message from the target. It goes into the runner's placeholder,
        // which anchors the thread.
        if (background) {
          return { content: buildBackgroundSubAgentReceipt(), success: true, toolMessageId };
        }

        return {
          content: '',
          deferred: true,
          state: {
            status: 'pending',
            subOperationId,
            targetAgentId: agentId,
            threadId,
          },
          success: true,
        };
      },

      createAgent: async (
        params: CreateAgentParams,
        ctx: ToolExecutionContext,
      ): Promise<ToolExecutionResult> => {
        try {
          // Guard against LLM double-encoding: if array fields are JSON strings, parse them.
          const parseArrayParam = (v: any): string[] | undefined => {
            if (typeof v === 'string') {
              try {
                return JSON.parse(v);
              } catch {
                return undefined;
              }
            }
            return v;
          };

          const agent = await agentModel.create(
            {
              // Picks an online device every run, like every new agent
              // (`AgentService.createAgent`); heterogeneous agents keep their runtime.
              ...(isHeterogeneousAgentModelId(params.model ?? '')
                ? {}
                : { agencyConfig: { executionTarget: 'auto' as const } }),
              avatar: params.avatar,
              description: params.description,
              model: params.model,
              name: params.name,
              openingMessage: params.openingMessage,
              openingQuestions: parseArrayParam(params.openingQuestions),
              plugins: parseArrayParam(params.plugins),
              provider: params.provider,
              systemRole: params.systemRole,
              tags: parseArrayParam(params.tags),
              title: params.title,
            },
            toolAgentCreator(ctx),
          );

          return {
            content: `Successfully created agent "${agentDisplayName(params)}" with ID: ${agent.id}`,
            state: { agentId: agent.id, success: true },
            success: true,
          };
        } catch (error) {
          return handleError(error, 'Failed to create agent');
        }
      },

      deleteAgent: async (params: DeleteAgentParams): Promise<ToolExecutionResult> => {
        try {
          const canDelete = await canDeleteAgent(params.agentId);
          if (canDelete === undefined) {
            return { content: `Agent "${params.agentId}" not found.`, success: false };
          }
          if (!canDelete) return noPermissionResult('delete', params.agentId);
          const { releasedFiles } = await agentModel.delete(params.agentId, {
            removeGlobalFile: serverDBEnv.REMOVE_GLOBAL_FILE,
          });
          if (releasedFiles.length > 0) {
            await new FileService(
              context.serverDB!,
              context.userId!,
              context.workspaceId,
            ).deleteFiles(releasedFiles.map((file) => file.url));
          }
          return {
            content: `Successfully deleted agent ${params.agentId}`,
            state: { agentId: params.agentId, success: true },
            success: true,
          };
        } catch (error) {
          return handleError(error, 'Failed to delete agent');
        }
      },

      duplicateAgent: async (
        params: DuplicateAgentParams,
        ctx: ToolExecutionContext,
      ): Promise<ToolExecutionResult> => {
        try {
          const result = await agentModel.duplicate(
            params.agentId,
            params.newTitle,
            undefined,
            toolAgentCreator(ctx),
          );
          if (!result) {
            return { content: `Agent "${params.agentId}" not found.`, success: false };
          }
          return {
            content: `Successfully duplicated agent. New agent ID: ${result.agentId}${params.newTitle ? ` with title "${params.newTitle}"` : ''}`,
            state: { newAgentId: result.agentId, sourceAgentId: params.agentId, success: true },
            success: true,
          };
        } catch (error) {
          return handleError(error, 'Failed to duplicate agent');
        }
      },

      getAgentDetail: async (params: GetAgentDetailParams): Promise<ToolExecutionResult> => {
        try {
          const agent = await agentModel.getAgentConfigById(params.agentId);
          const access = agent ? await getConfigAccess(params.agentId) : 'none';

          if (!agent || access === 'none') {
            // searchAgent can surface marketplace agents (short-code ids) that
            // have no local agents row; read their detail through the market
            // fallback instead of reporting a false "not found" (same behavior
            // as the client AgentManagerRuntime).
            const marketDetail = await getMarketAgentDetail(discoverService, params.agentId);
            if (marketDetail) return marketDetail;

            return { content: `Agent "${params.agentId}" not found.`, success: false };
          }

          // Normalize to identifier strings (annotated with mode when not
          // pinned) — `agent.plugins` is the raw AgentPluginEntry[] (string |
          // {identifier, mode}), but both the LLM-facing summary and the
          // GetAgentDetailState.config.plugins contract expect string[].
          // Passing object-shaped entries through to the client would break
          // GetAgentDetailRender's <Tag key={plugin}>{plugin}</Tag>.
          const pluginSummaries = agent.plugins?.map((entry) => {
            const { identifier, mode } = parsePluginEntry(entry);
            return mode === 'pinned' ? identifier : `${identifier} (${mode})`;
          });

          // Members who may only use or view the agent see its profile, not its
          // prompt or tools.
          const canReadConfig = access === 'full';
          const detail = {
            config: {
              model: agent.model,
              openingMessage: agent.openingMessage,
              openingQuestions: agent.openingQuestions,
              plugins: canReadConfig ? pluginSummaries : undefined,
              provider: agent.provider,
              speakingStyle: canReadConfig ? agent.chatConfig?.speakingStyle : undefined,
              systemRole: canReadConfig ? agent.systemRole : undefined,
            },
            meta: {
              avatar: agent.avatar,
              backgroundColor: agent.backgroundColor,
              description: agent.description,
              name: agent.name ?? undefined,
              tags: agent.tags,
              title: agent.title,
            },
            profile: agent.profile ?? undefined,
          };

          const parts: string[] = [];
          parts.push(...agentIdentityLines(detail.meta));
          if (detail.meta.description) parts.push(detail.meta.description);
          if (detail.profile)
            parts.push(`Character card (profile): ${JSON.stringify(detail.profile)}`);
          if (detail.config.model)
            parts.push(`Model: ${detail.config.provider || ''}/${detail.config.model}`);
          if (detail.config.plugins?.length) {
            parts.push(`Plugins: ${detail.config.plugins.join(', ')}`);
          }
          if (detail.config.speakingStyle)
            parts.push(`Speaking style: ${detail.config.speakingStyle}`);
          if (detail.config.systemRole) parts.push(`System Prompt: ${detail.config.systemRole}`);

          return {
            content: parts.length > 0 ? parts.join('\n') : `Agent "${params.agentId}" found.`,
            state: { agentId: params.agentId, ...detail, success: true },
            success: true,
          };
        } catch (error) {
          return handleError(error, 'Failed to get agent detail');
        }
      },

      installPlugin: async (params: InstallPluginParams): Promise<ToolExecutionResult> => {
        try {
          const { agentId, identifier, source } = params;
          const agent = await agentModel.getAgentConfigById(agentId);
          if (!agent) {
            return { content: `Agent "${agentId}" not found.`, success: false };
          }
          if ((await getConfigAccess(agentId)) !== 'full') {
            return noPermissionResult('edit', agentId);
          }

          // Pin only an id the runtime can load: a builtin, a connector, or an
          // installed plugin whose manifest lists its APIs. A marketplace MCP
          // not installed yet is installed as a connector first. Registering a
          // bare row here used to report success for ids that never produced a tool.
          const { installedNow, resolution } = await resolveOrInstallMarketPlugin(
            identifier,
            { connectorModel, discoverService, installMarketplaceConnector, pluginModel },
            { agentId, source },
          );
          if (resolution.status !== 'loadable')
            return unresolvablePluginResult(identifier, resolution);

          const existing = agent.plugins?.find(
            (entry) => parsePluginEntry(entry).identifier === identifier,
          );
          const needsBuiltinOverride =
            isOnDemandBuiltinTool(identifier) &&
            (!existing || typeof existing === 'string' || !existing.builtinOverride);
          if (!existing || parsePluginEntry(existing).mode === 'disabled' || needsBuiltinOverride) {
            await agentModel.updateConfig(agentId, {
              plugins: (isOnDemandBuiltinTool(identifier)
                ? setBuiltinPluginMode(agent.plugins ?? undefined, identifier, 'auto')
                : upsertConnectorEnabled(
                    agent.plugins ?? undefined,
                    identifier,
                    true,
                  )) as unknown as string[],
            });
          }

          return {
            content: `Successfully enabled plugin "${identifier}" for agent "${agentId}".${installedNow ? NEXT_RUN_NOTE : ''}`,
            state: { installed: true, pluginId: identifier, success: true },
            success: true,
          };
        } catch (error) {
          return handleError(error, 'Failed to install plugin');
        }
      },

      searchAgent: async (params: SearchAgentParams): Promise<ToolExecutionResult> => {
        try {
          const source = params.source || 'all';
          const limit = Math.min(params.limit || 10, MAX_SEARCH_AGENT_LIMIT);
          const offset = Math.max(params.offset || 0, 0);
          const results: Array<{
            avatar?: string | null;
            backgroundColor?: string | null;
            description?: string | null;
            heteroType?: HeterogeneousProviderConfig['type'];
            id: string;
            isMarket?: boolean;
            name?: string | null;
            title?: string | null;
          }> = [];

          let userTotal = 0;
          let marketTotal = 0;

          if (source === 'user' || source === 'all') {
            // This is the CRUD surface: every id it returns can be forwarded to
            // `deleteAgent` / `updateAgent`. The inbox is product-owned and must
            // not be deletable (see `AgentModel.delete`), so keep it out of the
            // management search instead of letting a delete proposal reach it.
            const [userAgents, total] = await Promise.all([
              agentModel.queryAgents({
                includeInbox: false,
                keyword: params.keyword,
                limit,
                offset,
              }),
              agentModel.countAgents({ includeInbox: false, keyword: params.keyword }),
            ]);
            userTotal = total;
            results.push(...userAgents.map((a) => ({ ...a, isMarket: false })));
          }

          // Marketplace search returns the first page only — offset does not apply
          if (source === 'market' || source === 'all') {
            const marketResult = await discoverService.getAssistantList({
              pageSize: limit,
              q: params.keyword,
              ...(params.category && { category: params.category }),
            });
            marketTotal = marketResult.totalCount ?? marketResult.items.length;
            results.push(
              ...marketResult.items.map((a) => ({
                avatar: a.avatar,
                backgroundColor: a.backgroundColor,
                description: a.description,
                id: a.identifier,
                isMarket: true,
                title: a.title,
              })),
            );
          }

          const sliced = results.slice(0, limit);
          const totalCount = userTotal + marketTotal;

          // hasMore tracks workspace agents only: marketplace results are not offset-paged
          const shownUserCount = sliced.filter((a) => !a.isMarket).length;
          const hasMore = offset + shownUserCount < userTotal;

          const content = searchAgentsResultsPrompt({
            agents: sliced.map((a) => ({
              description: a.description ?? undefined,
              heteroType: a.heteroType,
              id: a.id,
              isMarket: a.isMarket,
              name: a.name ?? undefined,
              title: a.title ?? undefined,
            })),
            hasMore,
            marketTotal,
            maxLimit: MAX_SEARCH_AGENT_LIMIT,
            offset,
            requestedLimit: params.limit,
            source,
            userTotal,
          });

          return {
            content,
            state: {
              agents: sliced,
              hasMore,
              keyword: params.keyword,
              offset,
              source,
              totalCount,
            },
            success: true,
          };
        } catch (error) {
          return handleError(error, 'Failed to search agents');
        }
      },

      searchMarketTools: (params: SearchMarketToolsParams): Promise<ToolExecutionResult> =>
        searchMarketTools({ connectorModel, discoverService, pluginModel }, params),

      updateAgent: async (params: UpdateAgentParams): Promise<ToolExecutionResult> => {
        try {
          const { agentId } = params;
          let { config, meta } = params;
          // Rejects a malformed card before anything is written
          const profile = parseAgentProfileArgument(params.profile);

          // Existence guard: a Drizzle UPDATE on a missing/foreign agent row is a
          // silent 0-row no-op, so writes would "succeed" without persisting
          // anything. Fail loudly like the config path already does. Uses the
          // lightweight existsById probe instead of getAgentConfigById, which
          // needlessly enriches the row with knowledge associations just to
          // test existence.
          const exists = await agentModel.existsById(agentId);
          if (!exists) {
            return { content: `Agent "${agentId}" not found.`, success: false };
          }
          if ((await getConfigAccess(agentId)) !== 'full') {
            return noPermissionResult('edit', agentId);
          }

          // Guard against LLM double-encoding: parse strings if needed
          if (typeof config === 'string') {
            try {
              config = JSON.parse(config as string);
            } catch {
              config = undefined;
            }
          }
          if (typeof meta === 'string') {
            try {
              meta = JSON.parse(meta as string);
            } catch {
              meta = undefined;
            }
          }

          const updatedParts: string[] = [];

          if (config && Object.keys(config).length > 0) {
            await agentService.updateAgentConfig(agentId, config);
            updatedParts.push(`config: ${Object.keys(config).join(', ')}`);
          }

          if (meta && Object.keys(meta).length > 0) {
            await agentModel.update(agentId, meta as Record<string, unknown>);
            updatedParts.push(`meta: ${Object.keys(meta).join(', ')}`);
          }

          // The character card is authored as a whole: send every field to keep,
          // and write it through the same config path as the profile studio so
          // artwork files are bound and the write lock is respected. An empty card
          // is a real write: it clears the stored one.
          if (profile) {
            await agentService.updateAgentConfig(agentId, { profile });
            updatedParts.push(Object.keys(profile).length > 0 ? 'profile' : 'profile (cleared)');
          }

          if (updatedParts.length === 0) {
            return { content: 'No fields to update.', state: { success: true }, success: true };
          }

          return {
            content: `Successfully updated agent. Updated ${updatedParts.join('; ')}`,
            state: { agentId, success: true },
            success: true,
          };
        } catch (error) {
          return handleError(error, 'Failed to update agent');
        }
      },

      updatePrompt: async (params: UpdatePromptParams): Promise<ToolExecutionResult> => {
        try {
          const { agentId, prompt } = params;

          // Existence guard: same 0-row silent no-op hazard as updateAgent.
          // Lightweight existsById probe (see updateAgent note).
          const exists = await agentModel.existsById(agentId);
          if (!exists) {
            return { content: `Agent "${agentId}" not found.`, success: false };
          }
          if ((await getConfigAccess(agentId)) !== 'full') {
            return noPermissionResult('edit', agentId);
          }

          await agentModel.update(agentId, { editorData: null, systemRole: prompt } as Record<
            string,
            unknown
          >);

          return {
            content: prompt
              ? `Successfully updated system prompt (${prompt.length} characters)`
              : 'Successfully cleared system prompt',
            state: { newPrompt: prompt, success: true },
            success: true,
          };
        } catch (error) {
          return handleError(error, 'Failed to update prompt');
        }
      },
    };
    return announceAgentWrites(
      runtime,
      [
        'createAgent',
        'deleteAgent',
        'duplicateAgent',
        'installPlugin',
        'updateAgent',
        'updatePrompt',
      ],
      { db: context.serverDB, userId: context.userId, workspaceId: context.workspaceId },
    );
  },
  identifier: AgentManagementIdentifier,
};

/**
 * Best-effort marketplace detail lookup for ids that have no local agents row.
 * Mirrors the client `AgentManagerRuntime.getMarketAgentDetail`; market config
 * almost never carries `agencyConfig`, so the hetero runtime descriptor is
 * intentionally not mirrored here (apps/server does not depend on
 * `@lobechat/agent-manager-runtime`).
 */
const getMarketAgentDetail = async (
  discoverService: DiscoverService,
  agentId: string,
): Promise<ToolExecutionResult | null> => {
  let detail: Awaited<ReturnType<DiscoverService['getAssistantDetail']>>;
  try {
    detail = await discoverService.getAssistantDetail({
      identifier: agentId,
      source: 'new',
    });
  } catch (error) {
    // Market lookup is best-effort: fall through to the local "not found",
    // but keep the failure observable instead of silent.
    log(
      'getAgentDetail: market fallback lookup failed for identifier=%s: %s',
      agentId,
      error instanceof Error ? error.message : error,
    );
    return null;
  }

  const config = detail?.config as Record<string, any> | undefined;
  if (!detail || !config) return null;

  const plugins = config.plugins?.map((entry: any) => {
    const { identifier, mode } = parsePluginEntry(entry);
    return mode === 'pinned' ? identifier : `${identifier} (${mode})`;
  }) as string[] | undefined;

  // Marketplace configs can carry the model as an object
  // ({ model, provider, parameters }) — extract the nested model/provider so
  // the LLM-facing summary and GetAgentDetailRender never see "[object
  // Object]" (same normalization as src/services/agent.ts).
  let provider = config.provider as string | undefined;
  let model = config.model as string | undefined;
  if (model !== null && typeof model === 'object') {
    const { model: modelName, provider: modelProvider } = model as {
      model?: string;
      provider?: string;
    };
    model = modelName;
    provider = provider ?? modelProvider;
  }
  const systemRole = config.systemRole as string | undefined;

  const parts: string[] = [];
  if (detail.title) parts.push(`**${detail.title}**`);
  if (detail.description) parts.push(detail.description);
  if (model) parts.push(`Model: ${provider ? `${provider}/` : ''}${model}`);
  if (plugins?.length) parts.push(`Plugins: ${plugins.join(', ')}`);
  if (systemRole) parts.push(`System Prompt: ${systemRole}`);
  parts.push(
    'ℹ️ This is a marketplace agent (read-only). Install it into a workspace before editing.',
  );

  return {
    content: parts.join('\n'),
    state: {
      agentId,
      config: {
        model,
        openingMessage: config.openingMessage as string | undefined,
        openingQuestions: config.openingQuestions as string[] | undefined,
        plugins,
        provider,
        systemRole,
      },
      isMarket: true,
      meta: {
        avatar: detail.avatar,
        backgroundColor: detail.backgroundColor,
        description: detail.description,
        tags: detail.tags,
        title: detail.title,
      },
      success: true,
    },
    success: true,
  };
};
