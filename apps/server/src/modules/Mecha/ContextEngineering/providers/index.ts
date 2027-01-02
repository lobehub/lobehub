import { type AgentState, selectToolSourceMap } from '@lobechat/agent-runtime';
import { CredsIdentifier } from '@lobechat/builtin-tool-creds';
import {
  resolveUninstalledBuiltinTools,
  type UninstalledBuiltinToolsScope,
} from '@lobechat/builtin-tools';
import { AGENT_PLAN_FILE_TYPE } from '@lobechat/const';
import type { AvailablePluginInfo } from '@lobechat/context-engine';
import {
  type AgentContextDocument,
  agentDocumentChangesByMessage,
  type AgentDocumentIndexSnapshot,
  agentDocumentsFromSnapshot,
  reusablePinnedAgentDocumentIndex,
} from '@lobechat/context-engine/agent-document';
import type { ContextFactProviders, ContextFactRequest } from '@lobechat/mecha';
import { getOptedInPluginIds, isLiveAgentAccount, type ProviderConfig } from '@lobechat/types';

import { loadModels } from '@/business/client/model-bank/loadModels';
import { composioEnv } from '@/config/composio';
import { AgentModel } from '@/database/models/agent';
import { AgentAccountModel } from '@/database/models/agentAccount';
import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { ChatGroupModel } from '@/database/models/chatGroup';
import { ConnectorModel } from '@/database/models/connector';
import { FileModel } from '@/database/models/file';
import { MessageModel } from '@/database/models/message';
import { PluginModel } from '@/database/models/plugin';
import { TopicModel } from '@/database/models/topic';
import { TopicDocumentModel } from '@/database/models/topicDocument';
import { UserModel } from '@/database/models/user';
import { WorkspaceModel } from '@/database/models/workspace';
import { AiInfraRepos } from '@/database/repositories/aiInfra';
import type { TopicItem, UserSettingsItem } from '@/database/schemas';
import { visitorFileOwner } from '@/database/utils/visitorFile';
import { appEnv } from '@/envs/app';
import { isTrustedClientEnabled } from '@/libs/trusted-client';
import { getServerGlobalConfig } from '@/server/globalConfig';
import { loadConnectedComposioIds } from '@/server/modules/AgentRuntime/adapters/composioConnectedIds';
import type { RuntimePromptContext } from '@/server/modules/AgentRuntime/context';
import { buildPostProcessUrl, log } from '@/server/modules/AgentRuntime/executorHelpers';
import { resolveModelMediaCapabilities } from '@/server/modules/AgentRuntime/resolveModelMediaCapabilities';
import { canViewTopic } from '@/server/routers/lambda/_helpers/conversationResourceGuard';
import { applyPlatformAgentOverlay } from '@/server/services/agent/platformAgent';
import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { resolveConversationDocumentScope } from '@/server/services/agentDocuments/conversationScope';
import { findRevokedDocumentReads } from '@/server/services/agentDocuments/revokedReads';
import { AgentInboxService } from '@/server/services/agentIdentity/inbox';
import { getUserScopedAiProviderRuntimeState } from '@/server/services/aiProviderAccess';
import { MarketService } from '@/server/services/market';
import { listCredentialFacts } from '@/server/services/market/listCredentialFacts';
import { resolveSandboxSessionConfig } from '@/server/services/sandbox';
import { listGatedToolIds } from '@/server/services/toolExecution/gatedToolIds';
import { toAgentContextDocuments } from '@/utils/agentDocumentContextMapping';

import { type AgentDocumentIndexTurn, resolveServerAgentDocumentIndex } from './agentDocumentIndex';

export interface ServerContextFactSource {
  ctx: RuntimePromptContext;
  /**
   * The step's conversation and provider cache TTL. With it the documents
   * index renders from a snapshot kept across warm turns; without it, from
   * the live documents.
   */
  documentIndexTurn?: AgentDocumentIndexTurn;
  state: AgentState;
}

/** Which connector families this deployment offers (mirrors the global config). */
export const resolveServerConnectorFeatures = (): ContextFactRequest['features'] => ({
  composio: !!composioEnv.COMPOSIO_API_KEY,
  lobehubSkill: isTrustedClientEnabled(),
});

const toIsoString = (value: Date | string | null | undefined): string =>
  value instanceof Date ? value.toISOString() : (value ?? '');

const getAppUrl = (): string | undefined => {
  try {
    return appEnv.APP_URL;
  } catch {
    return process.env.APP_URL;
  }
};

/**
 * Server fact providers plus the request's shared run-topic read, which the
 * context builder also hands to execution-binding resolution.
 */
export interface ServerContextFactProviders extends ContextFactProviders {
  readRunTopic?: () => Promise<TopicItem | undefined>;
  /**
   * The documents a prompt always shows, without those it only lists. `rows` is
   * what they are made from, and making them can take long.
   */
  readShownDocuments?: (agentId: string) => Promise<{
    documents: () => Promise<AgentContextDocument[]>;
    rows: Awaited<ReturnType<AgentDocumentsService['findAgentContextRows']>>;
  }>;
}

/**
 * How the server fetches the facts the shared context rules ask for. Every
 * method is a plain lookup against the database, the market service or the
 * run's own tool set; which facts a turn needs, and what a share visitor may
 * see, is decided by `gatherContextFacts` in `@lobechat/mecha`.
 */
export const createServerContextFactProviders = ({
  ctx,
  documentIndexTurn,
  state,
}: ServerContextFactSource): ServerContextFactProviders => {
  const { serverDB, userId } = ctx;
  if (!serverDB || !userId) return {};
  const db = serverDB;
  const workspaceId = state.origin?.workspaceId ?? ctx.workspaceId;
  const runTopicId = state.origin?.topicId ?? ctx.topicId;
  let runTopicPromise: Promise<TopicItem | undefined> | undefined;
  const readRunTopic = () => {
    if (!runTopicPromise) {
      runTopicPromise = runTopicId
        ? // Authorized when the run started, and tagged with its asker when the run answers someone
          // else as the agent's owner.
          new TopicModel(db, userId, ctx.workspaceId, undefined, {
            includeShareVisitor: true,
          }).findById(runTopicId)
        : Promise.resolve(undefined);
    }
    return runTopicPromise;
  };

  let userSettingsPromise: Promise<UserSettingsItem | undefined> | undefined;
  const readUserSettings = () => {
    userSettingsPromise ??= new UserModel(db, userId).getUserSettings();
    return userSettingsPromise;
  };
  const documentAccessScope = resolveConversationDocumentScope({
    agentShareVisitor: ctx.agentShareVisitor,
    botContext: ctx.botContext ?? state.principal?.actor?.bot,
    topicId: runTopicId,
  });

  const contextDocuments = () =>
    new AgentDocumentsService(db, userId, workspaceId, undefined, documentAccessScope);

  // `listAgentDocuments` and `listAgentDocumentChanges` must render from the
  // same snapshot, and resolving one may write it, so resolve once per agent.
  const agentDocumentIndexes = new Map<
    string,
    Promise<{ docs: AgentContextDocument[]; snapshot?: AgentDocumentIndexSnapshot }>
  >();
  const loadAgentDocumentIndex = (agentId: string) => {
    let pending = agentDocumentIndexes.get(agentId);
    if (!pending) {
      pending = (async () => {
        // A later step of a run renders the index from the snapshot its first
        // step pinned, so it needs no progressive document. Skip reading them:
        // an agent can hold over 10k, and every step used to read them all.
        const pinned = documentIndexTurn
          ? reusablePinnedAgentDocumentIndex({
              messages: documentIndexTurn.messages,
              pinned: state.binding?.agentDocumentIndex,
            })
          : undefined;
        const docs = toAgentContextDocuments(
          await contextDocuments().getAgentContextDocuments(agentId, {
            excludeProgressive: !!pinned,
          }),
        );
        if (pinned) return { docs, snapshot: pinned };
        if (!documentIndexTurn) return { docs };
        try {
          const snapshot = await resolveServerAgentDocumentIndex({
            agentId,
            ctx,
            docs,
            state,
            turn: documentIndexTurn,
          });
          return { docs, snapshot };
        } catch (error) {
          // A snapshot only saves cache; never lose the documents over it.
          log('Agent-document index snapshot failed, rendering live documents: %O', error);
          return { docs };
        }
      })();
      agentDocumentIndexes.set(agentId, pending);
    }
    return pending;
  };

  return {
    findAgentDocument: async (agentId, documentId) => {
      const doc = await new AgentDocumentsService(
        db,
        userId,
        workspaceId,
        undefined,
        documentAccessScope,
      ).getDocumentById(documentId, agentId);
      return doc ? { content: doc.content, title: doc.title } : null;
    },

    findRevokedDocumentReads: async (agentId, documentIds) =>
      findRevokedDocumentReads(
        new AgentDocumentModel(db, userId, workspaceId, documentAccessScope),
        agentId,
        documentIds,
      ),

    findTopic: async (topicId) => {
      const isRunTopic = topicId === runTopicId;
      const topic = isRunTopic
        ? await readRunTopic()
        : await new TopicModel(db, userId, ctx.workspaceId).findById(topicId);
      if (!topic) return null;
      // The run's own conversation was authorized when the run started. Any
      // other topic is one a message names (`<refer_topic>`), and workspace
      // ownership matches every member's topics — so it must be one this user
      // may view.
      if (
        !isRunTopic &&
        !(await canViewTopic({ db, userId, workspaceId: ctx.workspaceId }, topic))
      ) {
        return null;
      }
      return {
        agentId: topic.agentId,
        groupId: topic.groupId,
        historySummary: topic.historySummary,
        id: topic.id,
        senderId: topic.senderId,
        summarizedAt: topic.metadata?.autoSummary?.summarizedAt,
        title: topic.title,
      };
    },

    getAgentDefinition: async (agentId) => {
      const row = await new AgentModel(db, userId, ctx.workspaceId).getAgentConfigById(agentId);
      const config = (row && (await applyPlatformAgentOverlay(row))) as Record<string, any> | null;
      if (!config) return null;
      return {
        ...config,
        plugins: getOptedInPluginIds(Array.isArray(config.plugins) ? config.plugins : undefined),
      };
    },

    getGroup: async (groupId) => {
      const chatGroupModel = new ChatGroupModel(db, userId, ctx.workspaceId);
      const [group, roster] = await Promise.all([
        chatGroupModel.findById(groupId),
        chatGroupModel.getGroupAgentsWithMeta(groupId),
      ]);
      if (!group) return null;
      return {
        config: group.config,
        content: group.content,
        members: roster.map((member) => ({
          agentId: member.agentId,
          description: member.description,
          role: member.role === 'supervisor' ? 'supervisor' : 'participant',
          title: member.title,
        })),
        title: group.title,
      };
    },

    getPlanDocument: async (topicId) => {
      const [planDocument] = await new TopicDocumentModel(db, userId, workspaceId).findByTopicId(
        topicId,
        { type: AGENT_PLAN_FILE_TYPE },
      );
      if (!planDocument) return null;
      return {
        content: planDocument.content,
        createdAt: toIsoString(planDocument.createdAt),
        description: planDocument.description,
        id: planDocument.id,
        metadata: planDocument.metadata as { todos?: unknown } | null,
        title: planDocument.title,
        updatedAt: toIsoString(planDocument.updatedAt),
      };
    },

    getUserInfo: async (targetUserId) => {
      const info = await UserModel.getInfoForAIGeneration(db, targetUserId ?? userId);
      return { language: info.preferredReplyLanguage, username: info.userName };
    },

    getWorkspaceContext: async (targetWorkspaceId) => {
      const appUrl = getAppUrl();
      if (!targetWorkspaceId) return { appUrl };
      const workspace = await new WorkspaceModel(db, userId).findById(targetWorkspaceId);
      if (!workspace?.slug)
        log('Workspace %s has no slug; skipping workspace context', targetWorkspaceId);
      return { appUrl, slug: workspace?.slug ?? undefined };
    },

    /**
     * The agent's own identity as first-class state: the live addresses it owns
     * and how much is unread in its inbox (never the messages themselves). Read
     * on every step so a message that landed mid-conversation is visible on the
     * next one — this is what the runtime relies on instead of carrying an
     * always-on mailbox tool.
     *
     * A share visitor never gets the agent's identity: it is the creator's.
     */
    listAgentAccountContext: async (agentId) => {
      const targetAgentId = agentId ?? state.origin?.agentId;
      if (!targetAgentId || ctx.agentShareVisitor) return undefined;

      const accounts = await new AgentAccountModel(db, userId, undefined, workspaceId).query({
        agentId: targetAgentId,
        liveOnly: true,
      });
      if (accounts.length === 0) return undefined;

      // `liveOnly` already drops retired kinds in SQL; re-assert it here so the
      // identity block can only ever name a kind the runtime has a provider for.
      const liveAccounts = accounts.filter(isLiveAgentAccount);
      if (liveAccounts.length === 0) return undefined;

      const summary = await AgentInboxService.summary(db, targetAgentId);

      return {
        accounts: liveAccounts.map((account) => ({
          capabilities: account.capabilities,
          displayName: account.displayName,
          identifier: account.identifier,
          kind: account.kind,
          provider: account.provider,
          status: account.status,
        })),
        inbox: summary,
      };
    },

    listAgentDocumentChanges: async (agentId) => {
      const index = await loadAgentDocumentIndex(agentId);
      return index.snapshot && agentDocumentChangesByMessage(index.snapshot);
    },

    listAgentDocuments: async (agentId) => {
      const { docs, snapshot } = await loadAgentDocumentIndex(agentId);
      // The index renders the snapshot, so documents created, edited or
      // deleted since do not rewrite the prompt prefix behind it; the change
      // notes (`listAgentDocumentChanges`) tell the model about them.
      return snapshot ? agentDocumentsFromSnapshot(docs, snapshot) : docs;
    },

    readShownDocuments: async (agentId) => {
      const service = contextDocuments();
      const rows = await service.findAgentContextRows(agentId, { excludeProgressive: true });
      return {
        documents: async () => toAgentContextDocuments(await service.projectContextRows(rows)),
        rows,
      };
    },

    // Connected = ACTIVE Composio connections across BOTH the legacy plugin
    // projection AND the connector table, plus the LobeHub skill providers
    // discovered for this run (their manifests are only fetched for connected
    // providers, so presence in the tool set is the connection).
    listConnectedConnectorIds: async (agentId) => {
      const connected = await loadConnectedComposioIds(db, userId, ctx.workspaceId, {
        agentId,
        topicId: ctx.topicId,
      });
      const sourceMap = selectToolSourceMap(state);
      for (const [identifier, source] of Object.entries(sourceMap)) {
        if (source === 'lobehubSkill') connected.add(identifier);
      }
      return connected;
    },

    listCredentials: async ({ workspaceId: scopeWorkspaceId }) => {
      // A bound eval connector can stand in for the builtin under the same id.
      // Neither discovery nor activation should consult the live vault for it.
      const source = selectToolSourceMap(state)[CredsIdentifier];
      if (source && source !== 'builtin') return undefined;

      // Frozen when the operation was created, so a run renders {{CREDS_LIST}}
      // without a Market round trip per step. The scope must match: inside a
      // workspace the agent only sees that workspace's shared credentials.
      const frozen = state.operationCredentials;
      if (frozen && frozen.workspaceId === scopeWorkspaceId) return frozen.credentials;

      // Read market accessToken from DB so the server-side runtime can
      // authenticate with the Market API instead of falling back to an
      // anonymous trustedClientToken (which 401s on creds endpoints).
      let marketAccessToken: string | undefined;
      try {
        const settings = await readUserSettings();
        marketAccessToken = (settings?.market as any)?.accessToken;
      } catch {
        // non-fatal — MarketService will fall back to trustedClientToken
      }
      const marketService = new MarketService({
        accessToken: marketAccessToken,
        userInfo: { userId },
      });
      const creds = await listCredentialFacts(marketService.market, scopeWorkspaceId);
      log('Fetched %d creds for {{CREDS_LIST}} substitution', creds.length);
      return creds;
    },

    // Custom MCP servers the user installed, beyond the shared catalog: custom
    // connectors (every install now) and the custom plugin rows older installs
    // left, one entry per identifier. Read from the tables: the run's tool
    // source map only classifies skill / Composio / client tools, so it cannot
    // tell a custom connector apart, and one the agent has not pinned yet must
    // still be offered to createAgent / updateAgent.
    listCustomPlugins: async () => {
      const [connectors, installed] = await Promise.all([
        new ConnectorModel(db, userId, ctx.workspaceId).queryPublic(),
        new PluginModel(db, userId, ctx.workspaceId).query(),
      ]);
      const plugins = new Map<string, AvailablePluginInfo>();
      for (const connector of connectors) {
        if (connector.sourceType !== 'custom') continue;
        plugins.set(connector.identifier, {
          description: connector.description ?? undefined,
          identifier: connector.identifier,
          name: connector.name || connector.identifier,
          type: 'custom',
        });
      }
      for (const plugin of installed) {
        if (plugin.type !== 'customPlugin' || plugins.has(plugin.identifier)) continue;
        plugins.set(plugin.identifier, {
          description: plugin.manifest?.meta?.description,
          identifier: plugin.identifier,
          name: plugin.manifest?.meta?.title || plugin.identifier,
          type: 'custom',
        });
      }
      return [...plugins.values()];
    },

    // Same source as the chat model picker: providers the workspace has enabled
    // (builtin defaults included, so LobeHub's own models are listed even with no
    // saved row), their enabled chat models, and the user's model access policy.
    // Reading saved `ai_models` rows alone listed models of disabled providers and
    // years-old rows, and left out the default models nobody had toggled.
    listEnabledProviders: async () => {
      const [{ aiProvider }, builtinModels] = await Promise.all([
        getServerGlobalConfig(),
        loadModels(),
      ]);
      const repos = new AiInfraRepos(
        db,
        userId,
        aiProvider as Record<string, ProviderConfig>,
        workspaceId,
      );
      const { enabledAiModels, enabledChatAiProviders } = await getUserScopedAiProviderRuntimeState(
        userId,
        () => repos.getAiProviderRuntimeState(),
      );

      return enabledChatAiProviders
        .map((provider) => ({
          id: provider.id,
          models: enabledAiModels
            .filter((model) => model.providerId === provider.id && model.type === 'chat')
            .map((model) => {
              const modelInfo = builtinModels.find(
                (m) => m.id === model.id && m.providerId === model.providerId,
              );
              return {
                // Same resolution as the run itself, so the list can't promise media
                // the run would drop: an empty row falls back to the card, a non-empty
                // one replaces it.
                abilities: {
                  ...model.abilities,
                  ...resolveModelMediaCapabilities({
                    builtinModels,
                    model: model.id,
                    provider: model.providerId,
                    serverModels:
                      aiProvider[model.providerId as keyof typeof aiProvider]?.serverModelLists,
                    userAbilities: model.abilities,
                  }),
                },
                description: modelInfo?.description,
                id: model.id,
                name: model.displayName || modelInfo?.displayName || model.id,
              };
            }),
          name: provider.name || provider.id,
        }))
        .filter((provider) => provider.models.length > 0);
    },

    listRecentAgents: async (limit) =>
      (await new AgentModel(db, userId, ctx.workspaceId).queryAgents({ limit })).map((a) => ({
        description: a.description,
        id: a.id,
        name: a.name,
        title: a.title,
      })),

    listGatedToolIds: () => listGatedToolIds({ userId, workspaceId }),

    // The uninstalled list lives on the user's tool settings, one slot per
    // workspace plus the personal one — the same slot the tool store reads.
    listUninstalledBuiltinIds: async () => {
      const settings = await readUserSettings();
      return resolveUninstalledBuiltinTools(
        settings?.tool as UninstalledBuiltinToolsScope | undefined,
        workspaceId,
      );
    },

    listSandboxFiles: async (topicId) =>
      new FileModel(db, userId).findFilesToInitInSandbox(
        topicId,
        visitorFileOwner(ctx.agentShareVisitor),
      ),

    // Resolved from the same inputs the cloud-sandbox runtime uses, so the model
    // is never told its files persist while its tools write to a directory that
    // does not — or the reverse. Keyed on `ctx.workspaceId` for the same reason
    // the runtime is: that is the workspace the trust token carries, and the
    // entitlement has to agree with the token that presents it.
    resolveSandboxPersistence: async () => {
      const sandboxTopicId = ctx.topicId ?? state.origin?.topicId;
      // The sandbox resolves the topic in the run workspace and excludes share
      // visitor topics; the shared run-topic read uses the same TopicModel
      // scope only when both ids and workspaces agree.
      const shareRunTopic =
        !!sandboxTopicId && sandboxTopicId === runTopicId && workspaceId === ctx.workspaceId;
      const { mode, cwd, claim, initialization, workingDir } = await resolveSandboxSessionConfig({
        isShareVisitorRun: Boolean(ctx.agentShareVisitor),
        // This is looked up before every model request and only says where the
        // repositories are. Whoever runs a command gets its own credential.
        omitCloneCredentials: true,
        serverDB: db,
        ...(shareRunTopic && { topic: readRunTopic }),
        topicId: sandboxTopicId,
        userId,
        // The run's workspace, the same one every other fact here is scoped to.
        // Reading the raw context instead looked the topic up in the personal
        // scope on any path that does not carry the id, found nothing, and
        // described a disposable sandbox to a run that had a persistent one —
        // so the model was told its files would not survive and worked in /tmp.
        workspaceId,
      });

      // What the topic's environment checks out, for the model to be told where
      // each repository is — on any sandbox, persistent or not.
      const repositories = (initialization?.sources ?? []).map((source) => ({
        ...(source.path && source.path !== '.' && { folder: source.path }),
        ...(source.ref && { ref: source.ref }),
        repository: source.url
          .replace(/^https:\/\/(www\.)?github\.com\//, '')
          .replace(/\.git$/, '')
          .replace(/\/$/, ''),
      }));

      if (claim) return { cwd, mode, workingDir, ...(repositories.length && { repositories }) };
      return repositories.length ? { mode: 'ephemeral' as const, repositories } : undefined;
    },

    listTopicMessages: async (topic) => {
      const messages = await new MessageModel(db, userId, ctx.workspaceId).query(
        {
          agentId: topic.agentId ?? undefined,
          groupId: topic.groupId ?? undefined,
          topicId: topic.id,
        },
        // The shared rules already proved a visitor may see this topic, so
        // the creator-facing agent-share exclusion must not apply here.
        { allowShareVisitor: true, postProcessUrl: buildPostProcessUrl(ctx) },
      );
      return messages.map((message) => ({
        content: typeof message.content === 'string' ? message.content : '',
        createdAt: message.createdAt,
        role: message.role,
      }));
    },

    readRunTopic,
  };
};
