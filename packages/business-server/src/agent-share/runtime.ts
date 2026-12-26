import type { LobeChatDatabase } from '@lobechat/database';
import type {
  AgentPluginEntry,
  AgentShareVisitorContext,
  AgentShareVisitorIds,
  CreateMessageParams,
  DBMessageItem,
  LobeAgentChatConfig,
} from '@lobechat/types';

import type { CreateTopicParams } from '@/database/models/topic';
import type { TopicItem } from '@/database/schemas';
import type { AgentShareGate } from '@/server/services/aiAgent/shareGate/types';

/**
 * The share lookups and writes a visitor run needs from the deployment that ships agent sharing.
 * Without one no share exists, so every default refuses the run.
 */
const unavailable = () => new Error('Agent sharing is not available on this deployment');

/** The run's agent, as the pipeline holds it after resolving its config. */
export interface ShareAutoGrantAgent {
  /** `auto` plugin entries, captured before the pinned-id collapse. */
  autoSkillIds: string[];
  chatConfig?: LobeAgentChatConfig;
  createdAt?: Date | string;
  /** `disabled` plugin entries, captured before the pinned-id collapse. */
  disabledPluginIds: string[];
  /** The resolved config's `plugins`, already collapsed to pinned ids. */
  plugins?: AgentPluginEntry[];
}

export interface ShareAgentScope {
  agent: ShareAutoGrantAgent;
  db: LobeChatDatabase;
  /** The creator's LobeHub connections, which only the Market knows. */
  listLobehubSkillProviderIds?: () => Promise<string[]>;
  /** The creator the run executes as. */
  userId: string;
  workspaceId?: string;
}

/** Settle the grants that follow the agent's own tools, once the run's agent config is known. */
export const resolveShareAutoAgentGrants = async (
  _gate: AgentShareGate,
  _scope: ShareAgentScope,
): Promise<AgentShareGate> => {
  throw unavailable();
};

/**
 * A run's gate from the live share, before {@link resolveShareAutoAgentGrants}, for a caller that
 * resolves the agent afterwards. Throws when the share no longer admits the visitor.
 */
export const readLiveShareGate = async (
  _visitor: AgentShareVisitorIds,
  _scope: Pick<ShareAgentScope, 'db' | 'userId'>,
): Promise<AgentShareGate> => {
  throw unavailable();
};

/** Rebuild a run's gate from the live share. Throws when the share no longer admits the visitor. */
export const restoreShareGate = async (
  _visitor: AgentShareVisitorContext,
  _scope: ShareAgentScope,
): Promise<AgentShareGate> => {
  throw unavailable();
};

/** Whether a run already under way is still covered by its share. Asked at every step. */
export const isShareRunStillAuthorized = async (
  _db: LobeChatDatabase,
  _params: { agentId: string; shareId: string; visitorUserId?: string },
): Promise<boolean> => false;

export interface ShareVisitorWriteScope {
  agentId: string;
  db: LobeChatDatabase;
  /** The share this request was authorized against, re-checked in the write's own transaction. */
  expectedShareId: string;
  ownerId: string;
  visitorUserId: string;
  workspaceId?: string;
}

/** Insert a visitor's new topic, unless the share stopped admitting them meanwhile. */
export const reserveShareVisitorTopic = async (
  _scope: ShareVisitorWriteScope,
  _params: CreateTopicParams,
  _id?: string,
): Promise<TopicItem> => {
  throw unavailable();
};

/** Insert a visitor's message, within the share's limits. */
export const reserveShareVisitorTurn = async (
  _scope: ShareVisitorWriteScope & { visitorFunded?: boolean },
  _params: CreateMessageParams,
  _id?: string,
): Promise<DBMessageItem | undefined> => {
  throw unavailable();
};
