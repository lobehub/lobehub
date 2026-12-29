import { z } from 'zod';

const seq = z.number().int().nonnegative();
const id = z.string().min(1).max(512);

export const loopContextSchema = z.object({
  llmCallId: id.optional(),
  budget: seq.optional(),
  compression: z.string().optional(),
  compressionThreshold: seq.optional(),
  estimated: z.boolean(),
  estimator: z.string().optional(),
  input: seq,
  media: seq.optional(),
  model: id,
  overage: seq.optional(),
  pendingActions: seq.optional(),
  provider: id,
  remaining: z.number().int(),
  reserved: seq,
  sampledAt: seq.optional(),
  sections: z.array(z.object({ estimated: z.boolean(), id, label: z.string(), tokens: seq })),
  unknown: z.array(z.string()).optional(),
  /** What the provider counted. Cache reads are a part of the input. */
  usage: z
    .object({
      inputCachedTokens: seq.optional(),
      totalInputTokens: seq.optional(),
      totalOutputTokens: seq.optional(),
      totalTokens: seq.optional(),
    })
    .optional(),
  window: seq,
});
export type LoopContext = z.infer<typeof loopContextSchema>;

/** A model request of a turn whose answer is stored. Counts the provider left out stay missing. */
export const loopContextLlmCallSchema = z.object({
  llmCallId: id,
  cached: seq.optional(),
  input: seq.optional(),
  model: id,
  output: seq.optional(),
  provider: id,
  iterationNo: seq,
  sentAtMs: seq.optional(),
  total: seq.optional(),
});
export type LoopContextLlmCall = z.infer<typeof loopContextLlmCallSchema>;

export const loopContextSummarySchema = z.object({
  llmCalls: z.array(loopContextLlmCallSchema).optional(),
  moreLlmCalls: z.boolean().optional(),
  generation: seq,
  historyRev: seq,
  last: loopContextSchema.optional(),
  operationId: id,
  preview: loopContextSchema,
  turnId: id,
});
export type LoopContextSummary = z.infer<typeof loopContextSummarySchema>;

const viewVersions = {
  epoch: seq,
  generation: seq,
  scope: id,
  viewSeq: seq,
};

/** A tool call the turn waits for somebody else to answer. */
export const loopOpenCallSchema = z.object({
  /** Only a call a client may run. */
  call: z
    .object({ apiName: id, arguments: z.string(), id: id.optional(), identifier: id })
    .optional(),
  deadline: seq.optional(),
  dispatchId: id,
  kind: z.enum(['tool_execute', 'tool_input_required']),
  toolCallId: id.optional(),
  toolMessageId: id,
});
export type LoopOpenCall = z.infer<typeof loopOpenCallSchema>;

export const loopViewSnapshotSchema = z.object({
  ...viewVersions,
  llmCallId: z.string().optional(),
  historyRev: seq,
  messageId: z.string(),
  model: z.string().optional(),
  openCalls: z.array(loopOpenCallSchema),
  operationId: id,
  provider: z.string().optional(),
  status: id,
  text: z.string(),
  turnId: id,
});
export type LoopViewSnapshot = z.infer<typeof loopViewSnapshotSchema>;

/** viewSeq belongs to the authorized view. It is unrelated to the socket's replay cursor. */
export const loopViewEventSchema = z.object({
  ...viewVersions,
  baseRev: seq,
  entity: id,
  entityVersion: seq,
  eventId: id,
  kind: z.enum(['turn.updated', 'result.available', 'history.committed']),
  payload: z.unknown(),
  turn: id,
});
export type LoopViewEvent = z.infer<typeof loopViewEventSchema>;

const commandId = z.string().min(1).max(128);
export const loopCommandInputSchema = z.discriminatedUnion('kind', [
  z.object({ commandId, kind: z.literal('stop') }),
  z.object({ commandId, kind: z.literal('switch'), model: id, provider: id }),
]);
export type LoopCommandInput = z.infer<typeof loopCommandInputSchema>;

/** One window of the user asks to run a call. `clientId` stays the same when it asks again. */
export const loopClaimInputSchema = z.object({ clientId: commandId, dispatchId: id, turnId: id });
export type LoopClaimInput = z.infer<typeof loopClaimInputSchema>;

/** `call` is the `data` of the previous engine's `tool_execute`, without its deadline. */
export const loopClientToolSchema = z.object({
  call: z.object({
    agentId: z.string().nullish(),
    apiName: id,
    arguments: z.string(),
    assistantMessageId: z.string().optional(),
    documentId: z.string().nullish(),
    groupId: z.string().nullish(),
    identifier: id,
    rootOperationId: z.string().optional(),
    scope: z.string().nullish(),
    sourceMessageId: z.string().nullish(),
    taskId: z.string().nullish(),
    threadId: z.string().nullish(),
    toolCallId: id,
    toolMessageId: z.string().optional(),
    topicId: z.string().nullish(),
  }),
  grant: z.string(),
});
export type LoopClientTool = z.infer<typeof loopClientToolSchema>;

export const loopClientResultSchema = z.object({
  dispatchId: id,
  grant: z.string().min(1),
  result: z.object({
    content: z.string().nullable(),
    error: z.object({ message: z.string(), type: z.string().optional() }).optional(),
    executionTimeMs: z.number().nonnegative().optional(),
    state: z.record(z.string(), z.unknown()).optional(),
    success: z.boolean(),
    toolCallId: id,
  }),
  turnId: id,
});
export type LoopClientResult = z.infer<typeof loopClientResultSchema>;

/** The turn that runs in a thread, in the form of a topic's running operation. */
export const loopThreadOperationSchema = z
  .object({
    agentId: id,
    assistantMessageId: z.string(),
    engine: z.literal('go-v1'),
    generation: seq,
    heteroType: z.string().nullish(),
    operationId: id,
    scope: z.string().optional(),
    startedAt: z.string().optional(),
    threadId: id,
    topicId: id,
    turnId: id,
  })
  .refine((marker) => marker.turnId === marker.operationId);
export type LoopThreadOperation = z.infer<typeof loopThreadOperationSchema>;
