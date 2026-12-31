import { z } from 'zod';

/**
 * Why a model request that still runs is worth a word to the person who waits for it. The names
 * are those of the timeouts that end a request much later.
 *
 * - `first_chunk`: nothing arrived since the request was sent.
 * - `stream_idle`: the answer began, and then nothing more came.
 * - `too_slow`: output still comes, but hardly any.
 */
export const MODEL_WAIT_STAGES = ['first_chunk', 'stream_idle', 'too_slow'] as const;
export type ModelWaitStage = (typeof MODEL_WAIT_STAGES)[number];

const ms = z.number().int().nonnegative();

/** A slow model request that is shown now. */
export const modelWaitSchema = z.object({
  /** When the server noticed it. Later news of the same run has a later time. */
  at: ms,
  /** How long it has lasted, by the clock of the server. That of a client can be wrong. */
  elapsedMs: ms,
  llmCallId: z.string().optional(),
  /** When it began: the last sign of the model, or the request itself. */
  since: ms,
  state: z.enum(MODEL_WAIT_STAGES),
});
export type ModelWait = z.infer<typeof modelWaitSchema>;

/**
 * A change of it. `resumed`: the model answers again. `ended`: the request is over, whatever
 * became of it.
 */
export interface ModelWaitChange extends Omit<ModelWait, 'state'> {
  state: ModelWaitStage | 'ended' | 'resumed';
}

export const isModelWaitStage = (state: unknown): state is ModelWaitStage =>
  (MODEL_WAIT_STAGES as readonly unknown[]).includes(state);
