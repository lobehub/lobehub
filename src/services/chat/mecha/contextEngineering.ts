import { LobeHubIdentifier } from '@lobechat/builtin-skills/manifests';
import { LobeActivatorIdentifier } from '@lobechat/builtin-tool-activator';
import { AgentBuilderIdentifier } from '@lobechat/builtin-tool-agent-builder';
import { isDesktop } from '@lobechat/const';
import type {
  AgentGroupConfig,
  LobeToolManifest,
  MemoryContext,
  OperationSkillSet,
  PipelineContextMetadata,
  ToolDiscoveryConfig,
  UserMemoryData,
} from '@lobechat/context-engine';
import { mentionsTopic } from '@lobechat/context-engine';
import { type ContextSnapshot, gatherContextFacts, runContextEngineering } from '@lobechat/mecha';
import { historySummaryPrompt } from '@lobechat/prompts';
import {
  agentIdentityLabel,
  type ContextReplayInput,
  manifestBaseIdentifier,
  type OpenAIChatMessage,
  type RuntimeAdditionalContextFragment,
  type RuntimeInitialContext,
  type RuntimeStepContext,
  type UIChatMessage,
} from '@lobechat/types';
import debug from 'debug';

import { getActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { isCanUseFC } from '@/helpers/isCanUseFC';
import { HOST_VARIABLE_GENERATORS } from '@/helpers/parserPlaceholder';
import { getAgentStoreState } from '@/store/agent';
import {
  agentByIdSelectors,
  agentChatConfigSelectors,
  agentSelectors,
} from '@/store/agent/selectors';
import { getChatGroupStoreState } from '@/store/agentGroup';
import { agentGroupSelectors } from '@/store/agentGroup/selectors';
import { getChatStoreState } from '@/store/chat';
import { getServerConfigStoreState, serverConfigSelectors } from '@/store/serverConfig';
import { getToolStoreState } from '@/store/tool';
import {
  installedImplicitBuiltinSkillIds,
  legacyDisabledBuiltinSkillsForRun,
} from '@/store/tool/slices/builtin/projection';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';

import {
  getRuntimeModelDisplayName,
  getRuntimeModelKnowledgeCutoff,
  isCanUseAudio,
  isCanUseVideo,
  isCanUseVision,
} from '../helper';
import {
  type BrowserShareVisitor,
  createBrowserContextFactProviders,
  resolveBrowserConnectorFeatures,
} from './contextFactProviders';
import { combineUserMemoryData, resolveTopicMemories, resolveUserPersona } from './memoryManager';
import { resolveClientSkills } from './skillEngineering';

const log = debug('context-engine:contextEngineering');

interface ContextEngineeringContext {
  /** Agent-materialized presentation contexts for this LLM call */
  additionalContexts?: readonly RuntimeAdditionalContextFragment[];
  /** The agent ID that will respond (for group context injection) */
  agentId?: string;
  /**
   * Attachments sent as a preview plus file id because the request's attachment
   * budget is spent (planned by `shouldCompress`).
   */
  attachmentPreviewFileIds?: string[];
  /**
   * Library skills the agent set to `auto` (`agents.plugins` tri-state). A
   * library skill is opt-in per agent, so one that is neither here nor in
   * `plugins` (pinned) is left out of the client skill pool.
   */
  autoSkillIds?: string[];
  contextReplay?: ContextReplayInput;
  /**
   * Identifiers the agent has explicitly disabled (`agents.plugins` tri-state).
   * Excluded from the client skill candidate pool entirely — not just left
   * out of `plugins` (pinned) — so a disabled skill is neither listed in
   * `<available_skills>` nor resolvable by name via `activateSkill`.
   */
  disabledPluginIds?: string[];
  /**
   * Tool IDs excluded from `<available_tools>` discovery (typically the tools
   * already enabled when the operation started). Keeping this anchored across
   * mid-operation tool activations prevents mutating the before-first-user
   * prefix message. Defaults to `tools`.
   */
  discoveryExcludedToolIds?: string[];
  discoveryManifests?: Record<string, LobeToolManifest>;
  /**
   * Runtime-resolved agent mode. Callers may force chat mode for models without
   * function calling while keeping the stored chatConfig unchanged.
   */
  enableAgentMode?: boolean;
  enableHistoryCount?: boolean;
  enableUserMemories?: boolean;
  /** Group ID for multi-agent scenarios */
  groupId?: string;
  historyCount?: number;
  historySummary?: string;
  /**
   * Initial context from Agent Runtime
   * Contains markdown and metadata captured at operation start
   */
  initialContext?: RuntimeInitialContext;
  inputTemplate?: string;
  knowledgeFileErrors?: ReadonlyMap<string, string>;
  /** Tool manifests with systemRole and API definitions */
  manifests?: LobeToolManifest[];
  /** Memory-related context for prompt/runtime behavior */
  memoryContext?: MemoryContext;
  messages: UIChatMessage[];
  model: string;
  /** Agent's enabled plugin/tool/skill identifiers (from agentConfig.plugins) */
  plugins?: string[];
  provider: string;
  sessionId?: string;
  /**
   * Present only when the run answers a share visitor. The shared rules then
   * withhold the creator's documents, onboarding profile and workspace links
   * and resolve topic references against the visitor's own conversations.
   */
  shareVisitor?: BrowserShareVisitor;
  /**
   * Step context from Agent Runtime
   * Contains latest XML structure updated each step
   */
  stepContext?: RuntimeStepContext;
  systemRole?: string;
  tools?: string[];
  /** Topic ID for plan/todo context injection */
  topicId?: string;
}

// REVIEW: Maybe we can constrain identity, preference, exp to reorder or trim the context instead of passing everything in
export const contextEngineeringDetailed = async ({
  contextReplay,
  additionalContexts,
  attachmentPreviewFileIds,
  messages = [],
  manifests,
  tools,
  model,
  provider,
  systemRole,
  inputTemplate,
  knowledgeFileErrors,
  enableUserMemories,
  enableHistoryCount,
  historyCount,
  historySummary,
  agentId,
  autoSkillIds,
  disabledPluginIds,
  discoveryExcludedToolIds,
  discoveryManifests,
  enableAgentMode,
  groupId,
  initialContext,
  plugins,
  shareVisitor,
  stepContext,
  topicId,
  memoryContext,
}: ContextEngineeringContext): Promise<{
  messages: OpenAIChatMessage[];
  metadata: PipelineContextMetadata;
}> => {
  log('tools: %o', tools);

  // Build agent group configuration if groupId is provided
  let agentGroup: AgentGroupConfig | undefined;
  if (groupId) {
    const groupStoreState = getChatGroupStoreState();
    const groupDetail = agentGroupSelectors.getGroupById(groupId)(groupStoreState);

    if (groupDetail?.agents && groupDetail.agents.length > 0) {
      const agentMap: AgentGroupConfig['agentMap'] = {};
      const members: AgentGroupConfig['members'] = [];

      // Find the responding agent to get its name and role
      let currentAgentName: string | undefined;
      let currentAgentRole: 'supervisor' | 'participant' | undefined;

      for (const agent of groupDetail.agents) {
        const role = agent.isSupervisor ? 'supervisor' : 'participant';
        // "Nasa (Shadow Arvin)": the name people call it by, and its role.
        const name = agentIdentityLabel(agent, 'Untitled Agent');

        agentMap[agent.id] = { name, role };
        members.push({ id: agent.id, name, role });

        // Capture responding agent info
        if (agentId && agent.id === agentId) {
          currentAgentName = name;
          currentAgentRole = role;
        }
      }

      agentGroup = {
        agentMap,
        currentAgentId: agentId,
        currentAgentName,
        currentAgentRole,
        groupTitle: groupDetail.title || undefined,
        members,
        // Use group.content as the group description (shared prompt/content)
        systemPrompt: groupDetail.content || undefined,
      };
      log('agentGroup built: %o', agentGroup);
    }
  }

  // Agent store state: chat mode, knowledge and identity of the responding agent.
  const agentStoreState = getAgentStoreState();
  // Example: preset-task calls omit `enableAgentMode`; preserve explicit chat mode
  // from stored config instead of letting MessagesEngine treat `undefined` as agent mode.
  const effectiveEnableAgentMode =
    enableAgentMode ?? agentChatConfigSelectors.currentChatConfig(agentStoreState).enableAgentMode;

  // Get enabled agent files with content and knowledge bases from agent store
  const agentFiles = agentSelectors.currentAgentFiles(agentStoreState);
  const agentKnowledgeBases = agentSelectors.currentAgentKnowledgeBases(agentStoreState);

  const fileContents = agentFiles.flatMap((file) => {
    if (!file.enabled) return [];
    const error =
      !file.content && agentId === agentStoreState.activeAgentId
        ? knowledgeFileErrors?.get(file.id)
        : undefined;
    if (!file.content && !error) return [];

    return [
      {
        content: file.content ?? '',
        ...(error && { error }),
        fileId: file.id,
        filename: file.name,
        originalChars: file.originalCharCount,
      },
    ];
  });

  const knowledgeBases = agentKnowledgeBases
    .filter((kb) => kb.enabled)
    .map((kb) => ({ description: kb.description, id: kb.id, name: kb.name }));

  // Resolve user memories: topic memories and user persona are independent layers
  // Both functions now read from cache only (no network requests) to avoid blocking sendMessage
  let userMemoryData: UserMemoryData | undefined;
  if (enableUserMemories) {
    const topicMemories = resolveTopicMemories();
    const persona = resolveUserPersona();
    userMemoryData = combineUserMemoryData(topicMemories, persona);
  }

  const userMemoryConfig =
    enableUserMemories && userMemoryData
      ? {
          enabled: enableUserMemories,
          memories: userMemoryData,
        }
      : undefined;

  // Build tool discovery config if lobe-activator is enabled
  const enabledToolSet = new Set(tools || []);
  const isLobeToolsEnabled = enabledToolSet.has(LobeActivatorIdentifier);

  let toolDiscoveryConfig: ToolDiscoveryConfig | undefined;
  if (isLobeToolsEnabled) {
    // Disabled tools and connectors the agent has off are in neither set: the
    // engine dropped their manifests, so listing them would only invite an
    // activation that cannot succeed.
    const disabledIdSet = new Set(disabledPluginIds ?? []);
    const discoveryExcludedSet = new Set(discoveryExcludedToolIds ?? tools ?? []);
    // The run's discovery pool is scoped to the conversation already; a
    // connector row's tool set is disabled with its connector
    const availableTools = Object.values(discoveryManifests ?? {})
      .filter(
        (manifest) =>
          !discoveryExcludedSet.has(manifest.identifier) &&
          !disabledIdSet.has(manifest.identifier) &&
          !disabledIdSet.has(manifestBaseIdentifier(manifest)),
      )
      .map(({ identifier, meta }) => ({
        description: meta?.description ?? '',
        identifier,
        name: meta?.title ?? identifier,
      }));

    if (availableTools.length > 0) {
      toolDiscoveryConfig = { availableTools };
      log('Tool discovery config built, available tools count: %d', availableTools.length);
    }
  }

  // Which facts this turn needs (plan, references, builder contexts, agent
  // management, credentials, connectors, onboarding, workspace links) is
  // decided by the shared rules; the browser only answers the lookups they
  // ask for, from the stores first.
  const chatStoreState = getChatStoreState();
  const agentConfig = agentId
    ? agentSelectors.getAgentConfigById(agentId)(agentStoreState)
    : undefined;
  const agentMeta = agentId ? agentSelectors.getAgentMetaById(agentId)(agentStoreState) : undefined;
  const agentItem = agentId ? agentByIdSelectors.getAgentById(agentId)(agentStoreState) : undefined;
  // The responding agent's chat config — the transient target's own row when
  // there is one, otherwise the current agent's.
  const respondingChatConfig =
    agentConfig?.chatConfig ?? agentChatConfigSelectors.currentChatConfig(agentStoreState);
  const facts = await gatherContextFacts(
    {
      agent: {
        // The current-agent chat config carries the skill activation mode the
        // management rule reads, even when `agentId` is a transient target.
        chatConfig: respondingChatConfig,
        description: agentMeta?.description,
        slug: agentItem?.slug,
        name: agentMeta?.name,
        title: agentMeta?.title,
      },
      agentId,
      disabledPluginIds,
      discoverableTools: toolDiscoveryConfig?.availableTools,
      // The Profile panel edits `activeAgentId` / `activeGroupId`, not the
      // builder agent that is answering.
      editingAgentId: tools?.includes(AgentBuilderIdentifier)
        ? chatStoreState.activeAgentId || agentId
        : undefined,
      editingGroupId: chatStoreState.activeGroupId || undefined,
      enabledToolIds: tools ?? [],
      features: resolveBrowserConnectorFeatures(),
      mentionedAgents: initialContext?.mentionedAgents,
      messages,
      shareVisitor,
      topicId,
      workspaceId: getActiveWorkspaceId() ?? undefined,
    },
    createBrowserContextFactProviders({ agentId, groupId, shareVisitor }),
  );

  // Profile skill choices contribute discovery metadata only.
  let enabledSkills: OperationSkillSet['skills'] | undefined;
  if (plugins) {
    // Manual mode narrows the pool itself, so an unselected skill is neither
    // listed nor resolvable by `activateSkill`.
    enabledSkills = (
      await resolveClientSkills(
        plugins,
        shareVisitor
          ? disabledPluginIds
          : [
              ...(disabledPluginIds ?? []),
              ...legacyDisabledBuiltinSkillsForRun(getToolStoreState(), agentConfig?.plugins),
            ],
        respondingChatConfig.skillActivateMode,
        // Reading another topic (`<refer_topic>` or a raw `tpc_` id) goes through `lh topic view`,
        // which the lobehub skill teaches.
        mentionsTopic(messages) ? [LobeHubIdentifier] : undefined,
        autoSkillIds,
        !shareVisitor && enableAgentMode !== false
          ? installedImplicitBuiltinSkillIds(
              getToolStoreState(),
              agentItem?.createdAt,
              respondingChatConfig,
            )
          : [],
      )
    ).skills;
  }

  // One timezone for every date the prompt renders — the core's temporal
  // placeholders (including `session_date`) and the system-date line — so a
  // run near midnight cannot carry two different dates.
  const userTimezone = userGeneralSettingsSelectors.currentTimezone(useUserStore.getState());

  // Everything gathered above is host-specific; shaping it into engine
  // parameters is shared with the server through `@lobechat/mecha`.
  const snapshot: ContextSnapshot = {
    agent: {
      documents: facts.agentDocuments,
      enableHistoryCount,
      // Pass the raw value through (explicit false preserved); the engine
      // treats undefined as enabled.
      enableStaleToolResultTrim: respondingChatConfig.enableStaleToolResultTrim,
      historyCount,
      // The agent's identity lives on the agent row (name/title), not in the
      // prompt text — inject it so the model can answer "who are you?" with
      // the name the user gave it instead of the product/model name.
      identity: { name: agentMeta?.name, title: agentMeta?.title },
      inputTemplate,
      knowledge: { fileContents, knowledgeBases },
      revokedDocumentReads: facts.revokedDocumentReads,
      systemRole,
    },
    // Desktop local/static URLs are not fetchable by remote providers or cloud tools.
    fileContext: {
      enabled: true,
      includeFileUrl: !isDesktop,
      previewFileIds: attachmentPreviewFileIds,
    },
    model: {
      capabilities: { isCanUseAudio, isCanUseFC, isCanUseVideo, isCanUseVision },
      displayName: getRuntimeModelDisplayName(model, provider),
      knowledgeCutoff: getRuntimeModelKnowledgeCutoff(model, provider),
      model,
      provider,
    },
    run: {
      contextReplay: contextReplay && {
        ...contextReplay,
        runtimeContext: {
          ...contextReplay.runtimeContext,
          replyLanguage: userGeneralSettingsSelectors.responseLanguage(useUserStore.getState()),
        },
      },
      enableMcpAppContext:
        !!getServerConfigStoreState() &&
        serverConfigSelectors.enableMcpApps(getServerConfigStoreState()!),
      additionalContexts,
      // MessagesEngine force-disables skills / agent-document injectors when this
      // is `false` (chat mode). ChatService resolves it from stored user intent
      // plus the selected model's function-call ability.
      enableAgentMode: effectiveEnableAgentMode,
      formatHistorySummary: historySummaryPrompt,
      historySummary,
      initialContext,
      messages,
      stepContext,
    },
    step: facts.step,
    tools: {
      enabledSkills,
      enabledToolIds: tools,
      manifests,
      // Selected skills/tools from user for this request
      selectedSkills: initialContext?.selectedSkills,
      selectedTools: initialContext?.selectedTools,
      toolDiscoveryConfig,
    },
    // Placeholders resolved by the shared rules (credentials, connectors,
    // sandbox files, agent / topic identity) plus the browser's own lazy
    // store-backed generators. Temporal placeholders are not among them: the
    // core renders those in the user's timezone, the same way on every host.
    variables: {
      ...facts.variables,
      ...HOST_VARIABLE_GENERATORS,
      // NOTICE(@nekomeowww): required by builtin-tool-memory/src/systemRole.ts —
      // the browser knows the effective effort (agent override, else the user
      // setting), which the agent row alone cannot tell.
      memory_effort: () => (userMemoryConfig ? (memoryContext?.effort ?? '') : ''),
    },
    world: {
      group: agentGroup,
      userMemory: userMemoryConfig,
      userTimezone,
    },
  };

  log('Input messages count: %d', messages.length);

  const result = await runContextEngineering(snapshot);
  const processed = result.messages;

  log('Output messages count: %d', processed.length);

  if (messages.length > 0 && processed.length === 0) {
    log(
      'WARNING: Messages were reduced to 0! Input messages: %o',
      messages.map((m) => ({ id: m.id, role: m.role })),
    );
  }

  return result;
};

export const contextEngineering = async (
  input: ContextEngineeringContext,
): Promise<OpenAIChatMessage[]> => (await contextEngineeringDetailed(input)).messages;
