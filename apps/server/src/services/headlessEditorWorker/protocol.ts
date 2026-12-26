import type { HeadlessEditorJob } from '@/server/services/agentDocuments/headlessEditorJobs';

/** One job sent to a worker thread. A thread runs one job at a time. */
export interface HeadlessEditorWorkerRequest<TJob = HeadlessEditorJob> {
  id: number;
  job: TJob;
}

/** What a worker thread answers for one job. */
export type HeadlessEditorWorkerResponse =
  | { id: number; type: 'result'; value: unknown }
  | { error: { message: string; name: string }; id: number; type: 'error' };

/**
 * Why a conversion did not run to an answer. None of these says anything about the document:
 * the same input may convert on the next try.
 *
 * - `timeout`: the conversion ran past its time limit (waiting for a thread included); the thread
 *   was terminated.
 * - `queue_full`: too many conversions were already waiting.
 * - `out_of_memory`: the thread ran out of its heap limit and was terminated.
 * - `worker_failed`: the thread exited or crashed without an answer.
 * - `start_failed`: no thread could be started at all.
 */
export type HeadlessEditorUnavailableReason =
  'out_of_memory' | 'queue_full' | 'start_failed' | 'timeout' | 'worker_failed';

/**
 * The headless editor could not convert the document. Callers that can do without the editor
 * snapshot degrade on this (for example, keep the Markdown and no editor data); every other error
 * comes from the conversion itself and means the same as it does on the request thread.
 */
export class HeadlessEditorUnavailableError extends Error {
  override name = 'HeadlessEditorUnavailableError';
  readonly reason: HeadlessEditorUnavailableReason;

  constructor(reason: HeadlessEditorUnavailableReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.reason = reason;
  }
}

export const isHeadlessEditorUnavailableError = (
  error: unknown,
): error is HeadlessEditorUnavailableError => error instanceof HeadlessEditorUnavailableError;
