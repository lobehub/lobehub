// @vitest-environment node
import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetOperationStatesForTesting } from '.';
import type { FakeTopicMetadata } from './testUtils';
import { buildEvent, createHarness } from './testUtils';

const anchor = () => ({
  assistantMessageId: 'asst-1',
  operationId: 'op-1',
  topicId: 'topic-1',
});

const snapshot = (
  chunkType: 'reasoning' | 'text',
  content: string,
  seq: number,
  offset?: number,
  timestamp = 1_700_000_000_000 + seq,
): AgentStreamEvent =>
  buildEvent(
    'stream_chunk',
    0,
    {
      chunkType,
      [chunkType === 'text' ? 'content' : 'reasoning']: content,
      snapshotMode: offset === undefined ? 'replace' : 'splice',
      ...(offset === undefined ? {} : { snapshotOffset: offset }),
      snapshotSeq: seq,
    },
    timestamp,
  );

describe('HeterogeneousPersistenceHandler splice snapshots beyond the persisted text', () => {
  beforeEach(() => __resetOperationStatesForTesting());
  afterEach(() => __resetOperationStatesForTesting());

  const setup = () => {
    const h = createHarness(anchor());
    const ingest = (events: AgentStreamEvent[], beforeApply?: () => void) =>
      h.handler.ingest({ beforeApply, events, operationId: 'op-1', topicId: 'topic-1' });
    return { h, ingest };
  };

  it('applies nothing and asks for a whole resend when the stored text lags the offset', async () => {
    const { h, ingest } = setup();
    await ingest([snapshot('text', 'Hel', 1)]);

    // A cold replica whose stored copy (3 chars) is behind the producer's offset (6):
    // the flush that would have carried 'lo ' never landed.
    __resetOperationStatesForTesting();
    const beforeApply = vi.fn();
    const outcome = await ingest([snapshot('text', 'world', 2, 6)], beforeApply);

    expect(outcome.resyncSnapshots).toEqual(['text']);
    expect(beforeApply).not.toHaveBeenCalled();
    expect(h.messages.get('asst-1')!.content).toBe('Hel');
    expect(h.messages.get('asst-1')!.metadata?.heteroTextSnapshotSeq).toBe(1);

    // The producer resends the same batch with the splice sent whole: applied once.
    const healed = await ingest([snapshot('text', 'Hello world', 2)], beforeApply);
    expect(healed.resyncSnapshots).toEqual([]);
    expect(beforeApply).toHaveBeenCalledTimes(1);
    expect(h.messages.get('asst-1')!.content).toBe('Hello world');
    await ingest([snapshot('text', '!', 3, 11)]);
    expect(h.messages.get('asst-1')!.content).toBe('Hello world!');
  });

  it('applies none of a batch whose second splice gaps, then the resend exactly once', async () => {
    const { h, ingest } = setup();
    await ingest([snapshot('text', 'Hel', 1)]);
    __resetOperationStatesForTesting();
    h.messageModel.updateStreamedContent.mockClear();
    h.messageModel.create.mockClear();

    const batch = [
      snapshot('text', 'lo', 2, 3, 1_700_000_000_201),
      snapshot('text', 'x', 3, 50, 1_700_000_000_202),
    ];
    const outcome = await ingest(batch);

    expect(outcome.resyncSnapshots).toEqual(['text']);
    // Not even the in-order first splice is applied or flushed.
    expect(h.messages.get('asst-1')!.content).toBe('Hel');
    expect(h.messageModel.updateStreamedContent).not.toHaveBeenCalled();

    // Resend: same events and seqs, the splices of the channel whole.
    const resend = [
      snapshot('text', 'Hello', 2, undefined, 1_700_000_000_201),
      snapshot('text', 'Hello, world', 3, undefined, 1_700_000_000_202),
    ];
    const healed = await ingest(resend);
    expect(healed.resyncSnapshots).toEqual([]);
    expect(h.messages.get('asst-1')!.content).toBe('Hello, world');
    expect(h.messageModel.updateStreamedContent).toHaveBeenCalledTimes(1);
  });

  it('does the same for reasoning, leaving the text channel alone', async () => {
    const { h, ingest } = setup();
    await ingest([snapshot('reasoning', 'thi', 1), snapshot('text', 'ok', 2)]);

    __resetOperationStatesForTesting();
    const outcome = await ingest([snapshot('reasoning', 'ng', 3, 5, 1_700_000_000_300)]);

    expect(outcome.resyncSnapshots).toEqual(['reasoning']);
    expect(h.messages.get('asst-1')!.reasoning?.content).toBe('thi');
    expect(h.messages.get('asst-1')!.content).toBe('ok');
  });

  it('reports every gapped channel once and applies nothing of the batch', async () => {
    const { h, ingest } = setup();
    await ingest([snapshot('text', 'a', 1), snapshot('reasoning', 'b', 2)]);
    __resetOperationStatesForTesting();

    const outcome = await ingest([
      snapshot('text', 'x', 3, 9, 1_700_000_000_301),
      snapshot('text', 'y', 4, 10, 1_700_000_000_302),
      snapshot('reasoning', 'z', 5, 9, 1_700_000_000_303),
    ]);

    expect(outcome.resyncSnapshots?.toSorted()).toEqual(['reasoning', 'text']);
    expect(h.messages.get('asst-1')!.content).toBe('a');

    // A batch that has no gap does not re-report an earlier one on a warm replica.
    const next = await ingest([snapshot('text', 'abc', 6)]);
    expect(next.resyncSnapshots).toEqual([]);
  });

  it('does not flag a splice that follows a replace of the same batch, nor a stale one', async () => {
    const { ingest } = setup();
    await ingest([snapshot('text', 'Hel', 1)]);
    __resetOperationStatesForTesting();

    const ok = await ingest([
      snapshot('text', 'Hello', 2, undefined, 1_700_000_000_401),
      snapshot('text', '!', 3, 5, 1_700_000_000_402),
    ]);
    expect(ok.resyncSnapshots).toEqual([]);

    // Seq 2 is a redelivery: skipped by the reducer whatever its offset.
    const stale = await ingest([snapshot('text', 'x', 2, 99, 1_700_000_000_403)]);
    expect(stale.resyncSnapshots).toEqual([]);
  });
});

describe('HeterogeneousPersistenceHandler content never moves backwards', () => {
  beforeEach(() => __resetOperationStatesForTesting());
  afterEach(() => __resetOperationStatesForTesting());

  // Regression: a request that timed out on one replica can still run to its
  // flush after the producer's retry, served by another replica, stored a newer
  // snapshot. The late flush then rolled the message back to older text.
  it('ignores a late flush whose snapshot is older than the stored one', async () => {
    const h = createHarness(anchor());
    // Replica B stores a newer snapshot while this (older) request is in flight:
    // after both state refreshes (loading the state and the batch's own; each ends
    // with the spine lookup) and before the request's own flush.
    const realSpine = h.messageModel.getLatestSpineMessageId.getMockImplementation()!;
    let spineLookups = 0;
    let overtaken = false;
    h.messageModel.getLatestSpineMessageId.mockImplementation(async (...args: [any]) => {
      spineLookups += 1;
      const spine = await realSpine(...args);
      if (spineLookups >= 2 && !overtaken) {
        overtaken = true;
        h.messages.set('asst-1', {
          ...h.messages.get('asst-1')!,
          content: 'newer text from B',
          metadata: { heteroTextSnapshotSeq: 9 },
        });
      }
      return spine;
    });

    await h.handler.ingest({
      events: [snapshot('text', 'older text', 3)],
      operationId: 'op-1',
      topicId: 'topic-1',
    });

    expect(overtaken).toBe(true);
    expect(h.messages.get('asst-1')!.content).toBe('newer text from B');
    expect(h.messages.get('asst-1')!.metadata?.heteroTextSnapshotSeq).toBe(9);
  });

  it('still writes a newer snapshot, an equal one, and raw deltas', async () => {
    const h = createHarness(anchor());
    const ingest = (events: AgentStreamEvent[]) =>
      h.handler.ingest({ events, operationId: 'op-1', topicId: 'topic-1' });

    await ingest([snapshot('text', 'one', 1)]);
    await ingest([snapshot('text', 'one two', 2)]);
    expect(h.messages.get('asst-1')!.content).toBe('one two');

    __resetOperationStatesForTesting();
    await ingest([snapshot('text', 'one two', 2)]);
    expect(h.messages.get('asst-1')!.content).toBe('one two');

    __resetOperationStatesForTesting();
    const delta = h.messages.get('asst-1')!;
    h.messages.set('asst-1', { ...delta, content: '', metadata: {} });
    await ingest([buildEvent('stream_chunk', 0, { chunkType: 'text', content: 'raw ' })]);
    await ingest([
      buildEvent('stream_chunk', 0, { chunkType: 'text', content: 'delta' }, 1_700_000_000_500),
    ]);
    expect(h.messages.get('asst-1')!.content).toBe('raw delta');
  });
});

describe('HeterogeneousPersistenceHandler splice pre-check across a step boundary', () => {
  beforeEach(() => __resetOperationStatesForTesting());
  afterEach(() => __resetOperationStatesForTesting());

  // The dry run (`findSnapshotGaps`) and the real pass must agree: a cold
  // replica that restores the step's assistant row from the DB, then crosses a
  // step boundary inside one batch, must neither report a false gap nor apply
  // a splice to the wrong message.
  it('reports no gap and applies both messages when a cold batch splices on each side of a step boundary', async () => {
    const h = createHarness(anchor());
    const metaState: FakeTopicMetadata = {
      runningOperation: { assistantMessageId: 'asst-1', operationId: 'op-1' },
    };
    h.topicModel.findById.mockImplementation(async (id: string) =>
      id === 'topic-1' ? { agentId: null, id, metadata: { ...metaState } } : null,
    );
    h.topicModel.updateMetadata.mockImplementation(async (_id: string, patch: any) => {
      Object.assign(metaState, patch);
    });
    const ingest = (events: AgentStreamEvent[]) =>
      h.handler.ingest({ events, operationId: 'op-1', topicId: 'topic-1' });
    const newStep = (stepIndex: number) => buildEvent('stream_start', stepIndex, { newStep: true });
    const at = (event: AgentStreamEvent, stepIndex: number) => ({ ...event, stepIndex });

    // Replica A: step 1 text, then the boundary opens step 2's assistant.
    await ingest([snapshot('text', 'Hel', 1), newStep(1), at(snapshot('text', 'Wor', 2), 1)]);
    const step2 = [...h.messages.values()].find(
      (m) => m.role === 'assistant' && m.id !== 'asst-1',
    )!;
    expect(h.messages.get('asst-1')!.content).toBe('Hel');
    expect(step2.content).toBe('Wor');

    // Replica B is cold: it restores step 2's assistant from the DB, splices it,
    // crosses into step 3 and splices there too.
    __resetOperationStatesForTesting();
    const outcome = await ingest([
      at(snapshot('text', 'ld', 3, 3), 1),
      newStep(2),
      at(snapshot('text', 'Nex', 4), 2),
      at(snapshot('text', 't', 5, 3), 2),
    ]);

    expect(outcome.resyncSnapshots).toEqual([]);
    expect(h.messages.get('asst-1')!.content).toBe('Hel');
    expect(h.messages.get(step2.id)!.content).toBe('World');
    const step3 = [...h.messages.values()].find(
      (m) => m.role === 'assistant' && m.id !== 'asst-1' && m.id !== step2.id,
    )!;
    expect(step3.content).toBe('Next');
  });
});
