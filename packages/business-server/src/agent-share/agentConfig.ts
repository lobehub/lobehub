import type { LobeChatDatabase } from '@lobechat/database';

import type { AgentModel } from '@/database/models/agent';

type AgentConfigPatch = NonNullable<Parameters<AgentModel['updateConfig']>[1]>;

export interface AgentConfigWrite {
  agentId: string;
  db: LobeChatDatabase;
  /** The model and provider an agent really runs on, account defaults included. */
  resolveModelSelection: (agent: {
    model?: string | null;
    provider?: string | null;
  }) => Promise<{ model: string; provider: string }>;
  userId: string;
  value: AgentConfigPatch;
  workspaceId?: string;
}

/**
 * Optional business hook around an agent config write: a deployment that restricts what a shared
 * agent may run on serializes the write against publishing the share.
 *
 * Default: write directly.
 */
export const withAgentConfigWriteLock = <T>(
  { db }: Pick<AgentConfigWrite, 'agentId' | 'db' | 'userId' | 'value' | 'workspaceId'>,
  write: (db: LobeChatDatabase) => Promise<T>,
): Promise<T> => write(db);

/**
 * Optional business hook: the patch to store, or a throw when the agent is shared and may not run
 * on what the patch selects. Default: the patch as given.
 */
export const resolveAgentConfigWrite = async ({
  value,
}: AgentConfigWrite): Promise<AgentConfigPatch> => value;
