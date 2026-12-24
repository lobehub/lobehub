import { z } from 'zod';

// Shapes of the actions the previous turn protocol stores. They go with it.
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
  reason: z.literal('nothing_to_compact').optional(),
});
export type LoopCompactionResult = z.infer<typeof loopCompactionResultSchema>;

export interface LoopCommandResult {
  acceptedSeq: number;
  duplicate: boolean;
  turnId: string;
}

export const loopActionDecisionSchema = z.object({
  commandId: z.string().min(1).max(128),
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
    commandId: z.string().min(1).max(128),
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
