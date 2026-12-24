import { z } from 'zod';

const seq = z.number().int().nonnegative();
const id = z.string().min(1).max(512);

export const loopContextSchema = z.object({
  adjustment: z.number().int().optional(),
  attemptId: id.optional(),
  // A failed projection can accompany the last confirmed request. Never
  // treat its counters as usage or a separate model invocation.
  blocked: z
    .object({
      source: z.enum(['provider', 'estimated']),
      input: seq.optional(),
      limit: seq.optional(),
      largest: seq.optional(),
      largestKind: z.enum(['system', 'tools', 'exchange']).optional(),
      repairs: seq.max(2),
    })
    .optional(),
  budget: seq.optional(),
  // A projection made before observing this attempt. A later provider
  // measurement is carried separately, never used as its own prediction.
  calibration: z
    .object({
      absoluteErrorAtZero: z.number().nonnegative().optional(),
      confidence: z.enum(['low', 'calibrated']),
      estimator: id,
      factor: z.number().positive().optional(),
      p95RelativeError: z.number().nonnegative().optional(),
      prediction: seq,
      rawInput: seq,
      samples: seq,
      signedMedian: z.number().optional(),
      source: z.literal('estimated'),
      zeroSamples: seq.optional(),
    })
    .optional(),
  compression: z.string().optional(),
  compressionThreshold: seq.optional(),
  disposition: z.string().optional(),
  estimated: z.boolean(),
  estimator: z.string().optional(),
  evidenceVersion: seq.optional(),
  input: seq,
  media: seq.optional(),
  model: id,
  overage: seq.optional(),
  pendingActions: seq.optional(),
  provider: id,
  rawInput: seq.optional(),
  remaining: z.number().int(),
  reserved: seq,
  safetyMargin: seq.optional(),
  sampledAt: seq.optional(),
  sections: z.array(z.object({ estimated: z.boolean(), id, label: z.string(), tokens: seq })),
  speed: z
    .object({
      firstKind: z.enum(['reasoning', 'text', 'tool']).optional(),
      firstTokenMs: seq.optional(),
      overallTokensPerSecond: z.number().nonnegative().optional(),
      partial: z.boolean().optional(),
      source: z.string(),
      tokensPerSecond: z.number().nonnegative().optional(),
      visibleMs: seq.optional(),
    })
    .optional(),
  unknown: z.array(z.string()).optional(),
  usage: z.record(z.string(), z.unknown()).optional(),
  // Same-route, contiguous execution only. The denominator for hits is the
  // full input of requests reporting cache reads, excluding missing data.
  usageSummary: z
    .object({
      costMicros: seq.optional(),
      costReports: seq,
      estimatedInputTokens: seq.optional(),
      estimatedOutputReports: seq.optional(),
      estimatedOutputTokens: seq.optional(),
      hitRate: z.number().min(0).max(1).optional(),
      inputReports: seq,
      inputTokens: seq.optional(),
      outputReports: seq.optional(),
      outputTokens: seq.optional(),
      readInputTokens: seq.optional(),
      readReports: seq,
      readTokens: seq.optional(),
      requests: seq,
      unpairedReadReports: seq.optional(),
      unpairedReadTokens: seq.optional(),
      writeReports: seq,
      writeTokens: seq.optional(),
    })
    .optional(),
  window: seq,
});
export type LoopContext = z.infer<typeof loopContextSchema>;

/** A reservation may never reach the provider. Never infer missing counts
 * from the total or add cache hits to the provider's input. */
export const loopContextAttemptSchema = z.object({
  attemptId: id,
  attemptNo: seq.positive(),
  cached: seq.optional(),
  input: seq.optional(),
  model: id,
  output: seq.optional(),
  provider: id,
  iterationNo: seq,
  sentAtMs: seq.optional(),
  status: z.enum(['reserved', 'not_sent', 'rejected', 'completed', 'failed', 'unknown']),
  total: seq.optional(),
});
export type LoopContextAttempt = z.infer<typeof loopContextAttemptSchema>;

export const loopContextSummarySchema = z.object({
  attempts: z.array(loopContextAttemptSchema).optional(),
  moreAttempts: z.boolean().optional(),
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
  attemptId: z.string().optional(),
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
