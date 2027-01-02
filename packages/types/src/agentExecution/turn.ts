import { z } from 'zod';

import { modelWaitSchema } from './modelWait';

const seq = z.number().int().nonnegative();
const id = z.string().min(1).max(512);

const contextPart = z.object({ estimated: z.boolean(), id, label: z.string(), tokens: seq });
/** A part of the context and, where it is split further, its own parts: the
 * skills of the instructions that list them. */
const contextPartWithItems = contextPart.extend({ children: z.array(contextPart).optional() });

export const turnContextSchema = z.object({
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
  sections: z.array(
    z.object({
      /** What the section is made of, largest first: the tools of the tool
       * definitions, the providers of the instructions, the memories and
       * other context before the first message. */
      children: z.array(contextPartWithItems).optional(),
      estimated: z.boolean(),
      id,
      label: z.string(),
      tokens: seq,
    }),
  ),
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
export type TurnContext = z.infer<typeof turnContextSchema>;

/** A model request of a turn whose answer is stored. Counts the provider left out stay missing. */
export const turnContextLlmCallSchema = z.object({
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
export type TurnContextLlmCall = z.infer<typeof turnContextLlmCallSchema>;

export const turnContextSummarySchema = z.object({
  llmCalls: z.array(turnContextLlmCallSchema).optional(),
  moreLlmCalls: z.boolean().optional(),
  generation: seq,
  historyRev: seq,
  last: turnContextSchema.optional(),
  operationId: id,
  preview: turnContextSchema,
  turnId: id,
});
export type TurnContextSummary = z.infer<typeof turnContextSummarySchema>;

const viewVersions = {
  epoch: seq,
  generation: seq,
  scope: id,
  viewSeq: seq,
};

/** A tool call the turn waits for somebody else to answer. */
export const turnOpenCallSchema = z.object({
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
export type TurnOpenCall = z.infer<typeof turnOpenCallSchema>;

export const turnViewSnapshotSchema = z.object({
  ...viewVersions,
  llmCallId: z.string().optional(),
  historyRev: seq,
  messageId: z.string(),
  model: z.string().optional(),
  /** Set while the model keeps the turn waiting. A kind that is new here is left out. */
  modelWait: modelWaitSchema.optional().catch(undefined),
  openCalls: z.array(turnOpenCallSchema),
  operationId: id,
  provider: z.string().optional(),
  status: id,
  text: z.string(),
  turnId: id,
});
export type TurnViewSnapshot = z.infer<typeof turnViewSnapshotSchema>;

/** viewSeq belongs to the authorized view. It is unrelated to the socket's replay cursor. */
export const turnViewEventSchema = z.object({
  ...viewVersions,
  baseRev: seq,
  entity: id,
  entityVersion: seq,
  eventId: id,
  kind: z.enum(['turn.updated', 'result.available', 'history.committed']),
  payload: z.unknown(),
  turn: id,
});
export type TurnViewEvent = z.infer<typeof turnViewEventSchema>;

const commandId = z.string().min(1).max(128);
export const turnCommandInputSchema = z.discriminatedUnion('kind', [
  z.object({ commandId, kind: z.literal('stop') }),
  z.object({ commandId, kind: z.literal('switch'), model: id, provider: id }),
]);
export type TurnCommandInput = z.infer<typeof turnCommandInputSchema>;

/** One window of the user asks to run a call. `clientId` stays the same when it asks again. */
export const turnClaimInputSchema = z.object({ clientId: commandId, dispatchId: id, turnId: id });
export type TurnClaimInput = z.infer<typeof turnClaimInputSchema>;

/** `call` is the `data` of the previous engine's `tool_execute`, without its deadline. */
export const turnClientToolSchema = z.object({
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
export type TurnClientTool = z.infer<typeof turnClientToolSchema>;

export const turnClientResultSchema = z.object({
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
export type TurnClientResult = z.infer<typeof turnClientResultSchema>;

/** The turn that runs in a thread, in the form of a topic's running operation. */
export const turnThreadOperationSchema = z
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
export type TurnThreadOperation = z.infer<typeof turnThreadOperationSchema>;
