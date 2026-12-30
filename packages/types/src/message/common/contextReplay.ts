import { z } from 'zod';

import type { OpenAIChatMessage } from '../../openai/chat';

/** A rendered machine contribution. The anchor describes its historical placement. */
export interface ContextReplaySegment {
  key: string;
  messages: Array<OpenAIChatMessage & { id: string }>;
  sourceIds: string[];
}

/**
 * The persisted execution choice a run started under: the topic's device pin,
 * the agent's bound device and the agent's execution target. Dispatch compares
 * it with the current persisted values to detect a change the user made after
 * the run started — never with the device the run was routed to, which can
 * legitimately differ (offline fallback, `auto` pick, wake-up, mid-run pick).
 */
export interface ContextReplayExecutionBinding {
  agentDeviceId: string | null;
  /** Absent on snapshots written before it was recorded: "unknown", not "none". */
  executionTarget?: 'auto' | 'device' | 'local' | 'none' | 'sandbox' | null;
  topicDeviceId: string | null;
}

export interface ContextReplaySnapshot {
  changes: ContextReplaySegment[];
  createdBy?: string;
  executionBinding?: ContextReplayExecutionBinding;
  historyStartId?: string;
  /**
   * Its sources, inherited ones included, are limited to documents a prompt showed or a tool
   * named, plus the few a shortened older list could not rule out. Absent on snapshots that may
   * still list every document of the agent.
   */
  injectedSourcesOnly?: boolean;
  invalidated?: boolean;
  invocationId: string;
  parentSnapshotId?: string;
  sessionKey: string;
  sourceIds: string[];
  /** Present at the start of a baseline, not copied into every subsequent delta. */
  system?: OpenAIChatMessage[];
  toolDefinitions?: Record<string, string>;
  version: 1;
}

/** What a history reset dropped and why; reported to the host as it is decided. */
export interface ContextReplayHistoryReset {
  /** Snapshots in the visible history the host invalidated when loading them. */
  invalidatedSnapshots: number;
  /** Top-level messages the model still sees, out of `totalMessages`. */
  keptMessages: number;
  /** The host asked for it (`resetHistory`), rather than a lost source forcing it. */
  requested: boolean;
  /** Sources whose lost access forced the reset. */
  revokedSourceIds: string[];
  totalMessages: number;
}

export interface ContextReplayInput {
  actorId?: string;
  committedSnapshot?: ContextReplaySnapshot;
  executionBinding?: ContextReplayExecutionBinding;
  /**
   * Which of these sources, all revoked, were deleted: nobody can read them any more. One that this
   * caller merely may not read is not among them. Only libraries (`knowledgeBase:`) are asked for.
   */
  findDeletedSources?: (sourceIds: string[]) => Promise<string[]>;
  /**
   * Which of these ids are documents of the agent: a binding id, or the id of the document or
   * uploaded file behind it. Maps each to its binding ids and leaves out the rest. Readable or
   * not: `validateSources` judges that.
   */
  findHeldDocuments?: (ids: string[]) => Promise<Record<string, string[]>>;
  historyStartId?: string;
  /**
   * Agent document and parent document ids this build checked and may inject. Set by the engine, never
   * by the host; the document injectors render nothing outside it.
   */
  injectableDocumentRefs?: ReadonlySet<string>;
  /** Whether every earlier snapshot this build inherits from is `injectedSourcesOnly` too. */
  injectedSourcesOnly?: boolean;
  invocationId: string;
  /**
   * Called once when this build drops the history before the latest user turn. The request
   * can still succeed with that shorter context, so this is the only record of the loss.
   */
  onHistoryReset?: (reset: ContextReplayHistoryReset) => void;
  resetHistory?: boolean;
  /** Current access decisions, checked again even when retrying a committed snapshot. */
  revokedSourceIds?: string[];
  runtimeContext?: Record<string, string | number | boolean | string[] | undefined>;
  sessionKey?: string;
  sourceIdsByProvider?: Record<string, string[]>;
  /** Host authorization; a failed lookup is treated as revoked, never as allowed. */
  validateSources?: (sourceIds: string[]) => Promise<string[]>;
  withheldSourceIds?: string[];
}

const ReplayMessageSchema = z.object({
  content: z.string(),
  id: z.string().optional(),
  name: z.string().optional(),
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  tool_call_id: z.string().optional(),
  tool_calls: z
    .array(
      z.object({
        function: z.object({ arguments: z.string(), name: z.string() }),
        id: z.string(),
        type: z.literal('function'),
      }),
    )
    .optional(),
});

export const ContextReplaySnapshotSchema = z.object({
  executionBinding: z
    .object({
      agentDeviceId: z.string().nullable(),
      executionTarget: z.enum(['auto', 'device', 'local', 'none', 'sandbox']).nullable().optional(),
      topicDeviceId: z.string().nullable(),
    })
    .optional(),
  historyStartId: z.string().optional(),
  injectedSourcesOnly: z.boolean().optional(),
  invalidated: z.boolean().optional(),
  changes: z.array(
    z.object({
      key: z.string(),
      messages: z.array(ReplayMessageSchema.extend({ id: z.string() })),
      sourceIds: z.array(z.string()),
    }),
  ),
  createdBy: z.string().optional(),
  invocationId: z.string(),
  parentSnapshotId: z.string().optional(),
  sessionKey: z.string(),
  sourceIds: z.array(z.string()),
  system: z.array(ReplayMessageSchema).optional(),
  toolDefinitions: z.record(z.string(), z.string()).optional(),
  version: z.literal(1),
}) as z.ZodType<ContextReplaySnapshot>;
