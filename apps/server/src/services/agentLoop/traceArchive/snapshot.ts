import { promisify } from 'node:util';
import { zstdDecompress } from 'node:zlib';

import type { ExecutionSnapshot } from '@lobechat/agent-tracing';
import { recordedRequests, requestValues } from '@lobechat/agent-tracing/modelRequest';

import type { Step } from './codec';
import { expandStep, PoolIntegrityError } from './pool';
import { restoreAll, tooLarge } from './resolve';
import { readObject, TraceObjectLost, type TraceObjects } from './storage';

const decompress = promisify(zstdDecompress);
// Reading one step takes the whole file into memory. Go does not limit its
// size, so larger ones can only be downloaded.
const maxCompressed = 64 * 1024 * 1024;
const maxBytes = 256 * 1024 * 1024;

export type FinishedTrace = Omit<ExecutionSnapshot, 'loop' | 'steps'> & {
  loop: NonNullable<ExecutionSnapshot['loop']>;
  steps: Step[];
};

/** Reads what Go wrote after the end of a turn. */
export async function readSnapshot(
  objects: TraceObjects,
  key: string,
  operationId: string,
): Promise<FinishedTrace> {
  const compressed = await readObject(objects, key, maxCompressed).catch((error) => {
    throw (error as Error).name === 'FileTooLargeError' ? tooLarge() : error;
  });
  if (!compressed) throw new TraceObjectLost();
  const bytes = await decompress(compressed, { maxOutputLength: maxBytes }).catch((error) => {
    throw (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
      ? tooLarge()
      : new TraceObjectLost();
  });
  const snapshot = JSON.parse(bytes.toString('utf8')) as ExecutionSnapshot;
  if (snapshot.operationId !== operationId || snapshot.loop?.engine !== 'go-v1')
    throw new Error('A finished trace belongs to another operation');
  return snapshot as FinishedTrace;
}

/** The same step as {@link frozenSteps} reads from the segments. */
export function snapshotStep({ steps }: FinishedTrace, stepIndex: number): Step | undefined {
  const step = steps.find((one) => one.stepIndex === stepIndex);
  const ce = step?.contextEngine;
  if (!step || step.loop.inputSource === 'missing' || !(ce?.inputRefs || ce?.outputRef))
    return step;

  const pool = new Map(steps.flatMap((one) => Object.entries(one.contextEngine?.pool ?? {})));
  const lists: string[][] = [];
  for (let ref = ce.outputRef; ref !== undefined;) {
    const node = pool.get(ref) as { base?: string; refs: string[] } | undefined;
    if (!node || lists.length > pool.size) throw new PoolIntegrityError();
    lists.push(node.refs);
    ref = node.base;
  }
  return expandStep(
    step,
    { inputs: ce.inputRefs, messages: ce.outputRef ? lists.reverse().flat() : undefined },
    pool,
  );
}

export function snapshotRequests({ steps }: FinishedTrace, step: Step) {
  const pool = new Map(steps.flatMap(requestValues));
  return restoreAll(recordedRequests(step), (ref) => pool.get(ref));
}

const inside = (ranges: [number, number][] | undefined, index: number) =>
  !!ranges?.some(([first, last]) => first <= index && index <= last);

export function snapshotIndex({ loop, steps }: FinishedTrace, offset: number, limit: number) {
  const end = Math.min(loop.received ?? loop.covered, offset + limit);
  const page = Array.from({ length: Math.max(0, end - offset) }, (_, i) => offset + i);
  return {
    end,
    items: steps
      .filter(({ stepIndex }) => stepIndex >= offset && stepIndex < end)
      .map((step) => ({
        completedAt: new Date(step.completedAt),
        epoch: step.loop.epoch as number | undefined,
        iterationNo: step.loop.iterationNo,
        llmCallId: step.loop.llmCallId ?? null,
        startedAt: new Date(step.startedAt),
        stepIndex: step.stepIndex,
        stepType: step.stepType as string,
      })),
    unavailable: page.filter((index) => inside(loop.missingSteps, index)),
  };
}
