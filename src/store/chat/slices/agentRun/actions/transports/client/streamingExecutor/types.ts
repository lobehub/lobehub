import type { AgentRuntimeContext, AgentState, Cost, Usage } from '@lobechat/agent-runtime';
import type {
  ConversationContext,
  LobeAgentChatConfig,
  MessageMetadata,
  UIChatMessage,
} from '@lobechat/types';

export interface ExecuteClientAgentParams {
  /**
   * chatConfig overrides (thinking / reasoning-effort extend params) merged
   * over the resolved chatConfig, skipping nulled keys. Passed by
   * `runClientSubAgent` from the parent's `agencyConfig.subagent.chatConfig`.
   */
  chatConfigOverride?: Partial<LobeAgentChatConfig> | null;
  context: ConversationContext;
  disableTools?: boolean;
  initialContext?: AgentRuntimeContext;
  initialState?: AgentState;
  inPortalThread?: boolean;
  isSubAgent?: boolean;
  messages: UIChatMessage[];
  metadata?: Pick<MessageMetadata, 'trigger'>;
  /**
   * Forces the run onto a specific model, overriding the resolved agent config.
   * Resolved by the spawn site — `runClientSubAgent` passes the parent's
   * `agencyConfig.subagent` here. Group members deliberately don't, so they
   * keep their own model.
   */
  modelOverride?: { model: string; provider: string };
  operationId?: string;
  parentMessageId: string;
  parentMessageType: 'user' | 'assistant' | 'tool';
  parentOperationId?: string;
  skipCreateFirstMessage?: boolean;
  /** Already resolved for a resumed run and its initial operation tool set. */
  uninstalledBuiltinTools?: string[];
  userMessageId?: string;
}

export type ExecuteClientAgentResult = {
  cost?: Cost;
  model?: string;
  provider?: string;
  usage?: Usage;
} | void;
