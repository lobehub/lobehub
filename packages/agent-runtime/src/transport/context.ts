import type { ResolvedToolSet } from '@lobechat/context-engine';
import type {
  ContextReplayInput,
  ContextReplaySnapshot,
  MessageContextAccounting,
  ResolveToolActivationContext,
} from '@lobechat/types';

import type { AgentState, CallLLMPayload } from '../types';

/**
 * Inputs for building the final prompt sent to the model.
 *
 * The package passes the runtime-owned payload/state while adapters bind host
 * sources such as knowledge, skills, documents, persona, and topic references.
 */
export interface ContextBuildInput {
  [key: string]: unknown;
  contextReplay?: ContextReplayInput;
  model: string;
  payload: CallLLMPayload;
  provider: string;
  state: AgentState;
}

export interface ContextBuildOutput {
  /** Revalidate access on every network attempt, including automatic retries. */
  beforeDispatch?: () => Promise<void>;
  /**
   * Estimated token accounting of the final request (processed messages plus
   * the resolved `tools` array). Persisted on the assistant message as
   * `metadata.contextAccounting` for the chat input's context breakdown.
   */
  contextAccounting?: MessageContextAccounting;
  contextReplaySnapshot?: ContextReplaySnapshot;
  /**
   * Concrete execution model id when the requested model is an alias or virtual
   * model. Kept in-memory and out of serialized state so transport helpers such
   * as implicit cache TTL lookup match the model actually called.
   */
  executionModel?: string;
  getToolActivationContext?: ResolveToolActivationContext;
  /** Adapter-native prepared messages; kept in-memory and out of serialized state. */
  messages: unknown[];
  /** Adapter-native model extension parameters consumed by the LLM transport. */
  modelParameters?: unknown;
  preserveThinking?: boolean;
  replayAssistantReasoning: boolean;
  resolvedTools?: ResolvedToolSet;
}

/**
 * Builds the processed message list fed to the model (system role injection,
 * knowledge, skills, history shaping, reference resolution). Server adapter
 * wraps `serverMessagesEngine`; the client adapter wraps its own context build.
 *
 * Heavy outputs MUST stay out of the serialized agent state (Redis 10MB limit)
 * — the adapter routes large payloads to the trace sink, as today.
 */
export interface ContextBuilder {
  build: (input: ContextBuildInput) => Promise<ContextBuildOutput>;
}
