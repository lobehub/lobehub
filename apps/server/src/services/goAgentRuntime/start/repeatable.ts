import type { MessageInitShape } from '@bufbuild/protobuf';
import type { AgentState } from '@lobechat/agent-runtime';
import type { LobeToolManifest } from '@lobechat/context-engine';
import type { RepeatableToolSchema } from '@lobechat/proto/agent-runtime/input';

import { BUSINESS_REPEATABLE_APIS } from '@/business/server/agent-run/agentRuntimeRepeatableTools';
import type { LobeChatDatabase } from '@/database/type';
import { readOnlyConnectorTools } from '@/server/services/connector/readOnlyTools';

/**
 * The built-in calls that may run a second time when this server or the device
 * went away and nobody knows how the first try ended.
 *
 * The rest only read. A call that is not here ends as "outcome unknown", so
 * leave one out when it writes anything, spends the user's money, or gives its
 * answer only once, such as the new output of a command or unread mail.
 */
export const REPEATABLE_BUILTIN_APIS: Readonly<Record<string, readonly string[]>> = {
  // These start agents. The call names what it starts, so a second try finds it.
  'builtin-group-management': ['speak', 'broadcast', 'executeAgentTask', 'executeAgentTasks'],
  'lobe-agent': ['callSubAgent'],
  'lobe-agent-management': ['callAgent', 'getAgentDetail', 'searchAgent', 'searchMarketTools'],

  'agent-signal-feedback-intent': ['listManagedSkills', 'getManagedSkill'],
  'agent-signal-reflection': ['listManagedSkills', 'getManagedSkill'],
  'agent-signal-review': [
    'listManagedSkills',
    'getManagedSkill',
    'listSelfReviewProposals',
    'readSelfReviewProposal',
  ],
  'agent-signal-skill-curator': ['listManagedSkills', 'getManagedSkill'],
  'agent-signal-skill-management': ['listManagedSkills', 'getManagedSkill'],
  'builtin-acceptance-evidence': ['listCriteria'],
  'builtin-agent-builder': ['getAvailableModels', 'searchMarketTools'],
  // Reading the inbox or waiting for a mail marks what it gives as read.
  'builtin-agent-mail': ['listMailboxes', 'searchMessages', 'readMessage', 'readThread'],
  'builtin-artboard': [
    'readArtboard',
    'readArtboardFile',
    'checkArtboard',
    'listArtboards',
    'listArtboardComments',
  ],
  'builtin-attachments': ['readAttachment'],
  'builtin-calculator': [
    'calculate',
    'evaluate',
    'sort',
    'base',
    'differentiate',
    'defintegrate',
    'integrate',
    'execute',
    'limit',
    'solve',
  ],
  'builtin-dashboard': ['listDashboards', 'listWidgetPresets', 'getWidgetRuns'],
  'builtin-goal-report': ['readGoalGraph'],
  'builtin-goal-supervisor': ['inspectGoal', 'inspectTask', 'readArtifact'],
  'builtin-group-agent-builder': [
    'getAgentInfo',
    'searchAgent',
    'getAvailableModels',
    'searchMarketTools',
  ],
  'builtin-knowledge-base': [
    'listFiles',
    'getFileDetail',
    'listKnowledgeBases',
    'viewKnowledgeBase',
    'searchKnowledgeBase',
    'readKnowledge',
  ],
  'builtin-mcp-events': ['listEventTypes', 'listSubscriptions'],
  'builtin-project': ['listRunners', 'getEnvironment'],
  'builtin-skill-maintainer': ['listSkills', 'getSkill'],
  'builtin-skill-store': ['searchSkill'],
  'builtin-skills': ['activateSkill', 'readReference', 'listSkills', 'getSkill'],
  'builtin-user-memory': ['listUserMemories', 'queryTaxonomyOptions', 'searchUserMemory'],
  'builtin-video-generation': [
    'listVideoModels',
    'getVideoModelParameters',
    'getVideoGenerationStatus',
  ],
  'builtin-webhook': ['listWebhooks', 'listWebhookCalls'],
  'lobe-a2ui': ['readCardDocs'],
  'lobe-activator': ['activateTools'],
  'lobe-agent-documents': ['readDocument', 'listDocuments'],
  'lobe-browser': ['snapshot', 'screenshot', 'readPage', 'listTabs'],
  'lobe-canvas': ['readCanvasGuide', 'readCanvas', 'listCanvases'],
  'lobe-cloud-sandbox': [
    'listFiles',
    'readFile',
    'searchFiles',
    'grepContent',
    'globFiles',
    'analyzeStorage',
  ],
  'lobe-image-generation': [
    'listImageModels',
    'getImageModelParameters',
    'getImageGenerationStatus',
  ],
  'lobe-local-system': ['readFile', 'searchFiles', 'grepContent', 'globFiles'],
  'lobe-message': [
    'readMessages',
    'readDocument',
    'searchMessages',
    'getReactions',
    'listPins',
    'getChannelInfo',
    'listChannels',
    'getMemberInfo',
    'listThreads',
    'listPlatforms',
    'listBots',
    'getBotDetail',
    'listMessengers',
    'getMessengerDetail',
    'listMessengerPlatforms',
    'listMessengerLinks',
  ],
  'lobe-remote-device': ['listOnlineDevices'],
  'lobe-task': ['listTasks', 'listWorkspaceMembers', 'viewTask'],
  'lobe-web-browsing': ['search', 'crawlSinglePage', 'crawlMultiPages'],
};

/**
 * What the engine may call again, of everything the run can call or activate.
 * A connector can have the name of a built-in tool and is judged by its own.
 */
export async function repeatableTools(
  db: LobeChatDatabase,
  { operationToolSet }: AgentState,
): Promise<MessageInitShape<typeof RepeatableToolSchema>[]> {
  const manifests = Object.entries<LobeToolManifest>({
    ...operationToolSet?.deferredManifestMap,
    ...operationToolSet?.manifestMap,
  });
  const connectorIds = manifests.flatMap(([, { connector }]) => connector?.id ?? []);
  const readOnly = await readOnlyConnectorTools(db, [...new Set(connectorIds)]);
  return manifests.flatMap(([identifier, { api, connector, type }]) => {
    const names = connector
      ? readOnly.get(connector.id)
      : type === 'builtin'
        ? (REPEATABLE_BUILTIN_APIS[identifier] ?? BUSINESS_REPEATABLE_APIS[identifier])
        : undefined;
    const apis = api.map(({ name }) => name).filter((name) => names?.includes(name));
    return apis.length > 0 ? [{ apis, identifier }] : [];
  });
}
