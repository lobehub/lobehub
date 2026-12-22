import { z } from 'zod';

const seq = z.number().int().nonnegative();
const id = z.string().min(1).max(512);
const status = z.enum([
  'pending',
  'approved',
  'rejected',
  'claimed',
  'completed',
  'cancelled',
  'expired',
  'failed',
  'unknown',
]);

/** An authorized projection. Grants and transport credentials never enter the store. */
export const loopActionSchema = z.object({
  actionId: id,
  argsDigest: z.string().regex(/^[a-f0-9]{64}$/),
  arguments: z.string(),
  callId: id,
  deadlineMs: seq,
  executor: z.string(),
  inputRequired: z.boolean().optional(),
  inputRound: seq.optional(),
  /** MCP continuation version, independent of the tool action revision. */
  inputVersion: seq.positive().optional(),
  parentActionId: id.optional(),
  name: id,
  /** Opaque owner-only version of the approved device file targets. */
  resourceVersion: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  result: z.unknown().optional(),
  status,
  target: z.string(),
  version: seq,
  /** Owner's confirmed device binding. Null uses the device default. */
  workingDirectory: z.string().min(1).nullable().optional(),
});
export type LoopAction = z.infer<typeof loopActionSchema>;

/** Preview and manual compaction refer to immutable message boundaries, never summary text. */
export const loopManualCompactionSchema = z.object({
  afterTokens: seq,
  beforeTokens: seq,
  firstMessageId: id,
  lastMessageId: id,
  messageCount: seq.positive(),
});
export type LoopManualCompaction = z.infer<typeof loopManualCompactionSchema>;

export const loopCompactionInputSchema = z.object({
  agentId: id,
  beforeMessageId: id.optional(),
  model: id,
  /** Persisted tail of the rendered branch. Independent of the retry boundary. */
  parentMessageId: id.optional(),
  provider: id,
  threadId: id.optional(),
  topicId: id,
});
export type LoopCompactionInput = z.infer<typeof loopCompactionInputSchema>;

export const loopCompactionResultSchema = z.object({
  applied: z.boolean(),
  manualCompaction: loopManualCompactionSchema.optional(),
  reason: z.literal('nothing_to_compact').optional(),
});
export type LoopCompactionResult = z.infer<typeof loopCompactionResultSchema>;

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
  manualCompaction: loopManualCompactionSchema.optional(),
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
export const loopViewSnapshotSchema = z.object({
  ...viewVersions,
  attemptId: z.string().optional(),
  context: loopContextSchema.optional(),
  heteroType: z.string().optional(),
  historyRev: seq,
  messageId: z.string(),
  operationId: id,
  pendingActions: z.array(loopActionSchema),
  pendingFollowUp: z.boolean().optional(),
  successorTurnId: id.optional(),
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
  kind: z.enum([
    'action.updated',
    'action.progress',
    'command.applied',
    'context.updated',
    'turn.updated',
    'result.available',
    'history.committed',
  ]),
  payload: z.unknown(),
  turn: id,
});
export type LoopViewEvent = z.infer<typeof loopViewEventSchema>;

const commandIdentity = { commandId: z.string().min(1).max(128), generation: seq.optional() };
export const loopCommandInputSchema = z.discriminatedUnion('kind', [
  z.object({ ...commandIdentity, kind: z.literal('stop') }),
  z.object({ ...commandIdentity, kind: z.literal('steer'), text: z.string().min(1) }),
  z.object({
    ...commandIdentity,
    kind: z.literal('followUp'),
    sourceOperationId: id.optional(),
    text: z.string().min(1),
  }),
  z.object({ ...commandIdentity, kind: z.literal('switch'), model: id, provider: id }),
]);
export type LoopCommandInput = z.infer<typeof loopCommandInputSchema>;
export const loopCommandResultSchema = z.object({
  acceptedSeq: seq,
  duplicate: z.boolean(),
  turnId: id,
});
export type LoopCommandResult = z.infer<typeof loopCommandResultSchema>;

export const loopActionDecisionSchema = z.object({
  commandId: commandIdentity.commandId,
  decision: z.enum(['approve', 'reject']),
  resourceVersion: loopActionSchema.shape.resourceVersion,
  text: z.string().optional(),
  version: seq,
});
export type LoopActionDecision = z.infer<typeof loopActionDecisionSchema>;
/** Only the owner may fetch the private challenge. Transport state, URLs and
 * form answers never travel in an ordinary action or gateway projection. */
export const loopToolInputSchema = z.object({
  version: seq,
  round: seq,
  requests: z.record(
    id,
    z.union([
      z.object({ mode: z.literal('url'), message: z.string(), url: z.string() }),
      z.object({
        mode: z.literal('form').optional(),
        message: z.string(),
        requestedSchema: z.record(z.string(), z.unknown()),
      }),
    ]),
  ),
});
export type LoopToolInput = z.infer<typeof loopToolInputSchema>;
export const loopToolAnswerSchema = z
  .object({
    commandId: commandIdentity.commandId,
    version: seq,
    round: seq,
    responses: z.record(
      id,
      z
        .object({
          action: z.enum(['accept', 'decline', 'cancel']),
          content: z
            .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
            .optional(),
        })
        .strict(),
    ),
  })
  .strict();
export type LoopToolAnswer = z.infer<typeof loopToolAnswerSchema>;
export const loopToolAnswerResultSchema = z.object({
  accepted: z.boolean(),
  duplicate: z.boolean(),
  version: seq,
});
export type LoopToolAnswerResult = z.infer<typeof loopToolAnswerResultSchema>;
export const loopActionClaimInputSchema = z.object({
  argsDigest: loopActionSchema.shape.argsDigest,
  claimId: id,
  target: z.string(),
  version: seq,
});
export type LoopActionClaimInput = z.infer<typeof loopActionClaimInputSchema>;
export const loopActionClaimResultSchema = z.object({
  alreadyDispatched: z.boolean(),
  /** Canonical invocation, returned only to the tab that won a browser claim. */
  browserTool: z
    .object({
      agentId: id,
      apiName: id,
      arguments: z.string(),
      assistantMessageId: id,
      callId: id,
      identifier: id,
      topicId: id,
    })
    .optional(),
  dispatchId: id,
  expiresAtMs: seq,
  grant: z.string(),
});
export type LoopActionClaimResult = z.infer<typeof loopActionClaimResultSchema>;

export const loopReceiptInputSchema = z.object({
  dispatchId: id,
  finishedAtMs: seq,
  grant: z.string().min(1),
  receiptId: id,
  resultJson: z.string(),
  startedAtMs: seq,
  status: z.enum(['completed', 'failed', 'cancelled', 'unknown']),
});
export type LoopReceiptInput = z.infer<typeof loopReceiptInputSchema>;
export const loopReceiptResultSchema = z.object({
  acceptedSeq: seq,
  duplicate: z.boolean(),
  ownerTurn: id,
  version: seq,
});
export type LoopReceiptResult = z.infer<typeof loopReceiptResultSchema>;

/** Projected from the authenticated thread head. Independent threads never
 * replace the main topic's runningOperation or inherit a sibling's ticket. */
export const loopThreadOperationSchema = z
  .object({
    agentId: id,
    topicId: id,
    threadId: id,
    operationId: id,
    turnId: id,
    assistantMessageId: id,
    engine: z.literal('go-v1'),
    generation: seq,
    scope: z.string().optional(),
    heteroType: z.string().nullish(),
    startedAt: z.string().optional(),
  })
  .refine((m) => m.turnId === m.operationId);

export const loopPendingActionsSchema = z.object({
  items: z.array(z.object({ action: loopActionSchema, operationId: id })),
  runningOperation: loopThreadOperationSchema.optional(),
});
