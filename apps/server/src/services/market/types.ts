import type { LobeToolManifest } from '@lobechat/context-engine';

export interface LobehubSkillExecuteParams {
  args: Record<string, any>;
  context?: { isShareVisitor?: boolean; topicId?: string };
  /** The tools the call was made from, which say whether it had accounts to choose from. */
  manifest?: Pick<LobeToolManifest, 'accountParam'>;
  provider: string;
  timeoutMs?: number;
  toolName: string;
}

export interface LobehubSkillExecuteResult {
  content: string;
  error?: { code: string; message?: string };
  success: boolean;
}
