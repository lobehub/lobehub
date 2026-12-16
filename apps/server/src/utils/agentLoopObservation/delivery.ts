import {
  currentObservationScope,
  type DeliverySink,
  getAgentLoopObservation,
  getAgentLoopObservers,
  notifyObserver,
  type StepExitNote,
} from './registry';
import { emitOperationLog } from './stepLog';

/** What the queue delivery said about itself, read off the request. */
export interface DeliveryNote {
  /** Delay the message was published with, in ms. */
  delayMs?: number;
  /** `timestamp` of the queued body: when the enqueuing process published it (epoch ms). */
  enqueuedAt?: number;
  lockRetryAttempt?: number;
  messageId?: string;
  operationId: string;
  /** Step the delivery resumed at instead of the delivered one (a parked inline envelope). */
  resumedAt?: number;
  /** `Upstash-Retried`: how many times the queue redelivered this message. */
  retried?: number;
  stepIndex: number;
}

/**
 * How a delivery ended, from its response and its steps:
 * - `executed`: at least one step ran the LLM or tools;
 * - `locked-requeued`: the step lock was held and the delivery re-queued itself, then ACKed;
 * - `locked-429`: the step lock was held and the re-queue budget is spent, retried by the queue;
 * - `stale`, `skipped`, `lock-free`, `init-ended`, `replayed`, `failed`: the first step's exit;
 * - `missing-metadata` (401), `invalid` (400), `error` (500).
 */
export const classifyDelivery = (status: number, steps: StepExitNote[]): string => {
  if (status === 429) return 'locked-429';
  if (status === 401) return 'missing-metadata';
  if (status === 400) return 'invalid';
  if (status >= 500) return 'error';
  if (steps.some((step) => step.exit === 'executed')) return 'executed';
  const first = steps[0]?.exit;
  if (first === 'locked') return 'locked-requeued';
  return first ?? 'none';
};

/** Why the inline loop queued a step it was handed instead of running it. */
export type DeliveryRequeueReason = 'boundary-flush-timeout' | 'deadline';

export class DeliveryObservation implements DeliverySink {
  boundaryWaitMs = 0;
  note?: DeliveryNote;
  requeued?: { reason: DeliveryRequeueReason; stepIndex: number };
  readonly steps: StepExitNote[] = [];

  private readonly receivedAt = Date.now();
  private readonly startedAt = performance.now();

  addStep(step: StepExitNote) {
    this.steps.push(step);
  }

  summarize(status: number) {
    const note = this.note;
    const phasesMs: Record<string, number> = {};
    for (const step of this.steps) {
      for (const [phase, ms] of Object.entries(step.phases)) {
        phasesMs[phase] = (phasesMs[phase] ?? 0) + ms;
      }
    }
    const queueLagMs =
      typeof note?.enqueuedAt === 'number' && note.enqueuedAt > 0
        ? Math.max(0, this.receivedAt - note.enqueuedAt - (note.delayMs ?? 0))
        : undefined;

    return {
      event: 'agent.delivery',
      operationId: note?.operationId,
      outcome: classifyDelivery(status, this.steps),
      status,
      stepIndex: note?.stepIndex,
      totalMs: Math.round(performance.now() - this.startedAt),
      ...(note?.resumedAt !== undefined && { resumedAt: note.resumedAt }),
      ...(note?.retried !== undefined && { retried: note.retried }),
      ...(note?.lockRetryAttempt !== undefined && { lockRetryAttempt: note.lockRetryAttempt }),
      ...(note?.messageId && { messageId: note.messageId }),
      ...(note?.delayMs !== undefined && { delayMs: note.delayMs }),
      ...(queueLagMs !== undefined && { queueLagMs }),
      boundaryWaitMs: Math.round(this.boundaryWaitMs),
      ...(this.requeued && { requeued: this.requeued }),
      phasesMs,
      steps: this.steps.map(({ exit, ownMs, stepIndex, totalMs }) => ({
        exit,
        ownMs,
        stepIndex,
        totalMs,
      })),
    };
  }
}

const currentDelivery = (): DeliveryObservation | undefined => {
  const delivery = currentObservationScope()?.delivery;
  return delivery instanceof DeliveryObservation ? delivery : undefined;
};

/**
 * Runs one queue delivery of `/run` with a delivery scope, then logs it (`agent.delivery`) and
 * hands it to the observers. Steps executed inside report into it.
 */
export const runInAgentDelivery = async (fn: () => Promise<Response>): Promise<Response> => {
  const registry = getAgentLoopObservation();
  const delivery = new DeliveryObservation();
  let status = 500;
  try {
    const response = await registry.als.run({ delivery }, fn);
    status = response.status;
    return response;
  } finally {
    if (delivery.note?.operationId) {
      const summary = delivery.summarize(status);
      emitOperationLog(summary as typeof summary & { operationId: string });
      notifyObserver(getAgentLoopObservers().delivery, summary);
    }
  }
};

/** Records what the delivery request said; a no-op outside {@link runInAgentDelivery}. */
export const noteAgentDelivery = (note: DeliveryNote) => {
  const delivery = currentDelivery();
  if (delivery) delivery.note = { ...delivery.note, ...note };
};

/** Records that the inline loop handed step `stepIndex` back to the queue, and why. */
export const noteDeliveryRequeue = (reason: DeliveryRequeueReason, stepIndex: number) => {
  const delivery = currentDelivery();
  if (delivery) delivery.requeued = { reason, stepIndex };
};

/** Adds time the inline loop waited at a step boundary for the previous step's deferred work. */
export const noteDeliveryBoundaryWait = (ms: number) => {
  const delivery = currentDelivery();
  if (delivery) delivery.boundaryWaitMs += ms;
};
