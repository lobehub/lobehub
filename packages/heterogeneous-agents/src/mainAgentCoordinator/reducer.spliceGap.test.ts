import { describe, expect, it } from 'vitest';

import { createMainAgentRunState, reduceMainAgent } from './index';

const ctx = { newId: () => 'msg_1', topicId: 'topic-1' };

const chunk = (
  chunkType: 'reasoning' | 'text',
  content: string,
  snapshotMode: 'replace' | 'splice',
  snapshotSeq: number,
  snapshotOffset?: number,
) => ({
  data: {
    chunkType,
    [chunkType === 'text' ? 'content' : 'reasoning']: content,
    snapshotMode,
    snapshotSeq,
    ...(snapshotOffset === undefined ? {} : { snapshotOffset }),
  },
  type: 'stream_chunk',
});

describe('main agent reducer: a splice beyond the text it holds', () => {
  // A cold replica restored a row that lags the producer's offset.
  const cold = () => ({
    ...createMainAgentRunState('A0'),
    accContent: 'Hel',
    accReasoning: 'thi',
    lastReasoningSnapshotSeq: 1,
    lastTextSnapshotSeq: 1,
  });

  it('skips the text splice, keeps the seq, and requests a replace', () => {
    const { intents, state } = reduceMainAgent(cold(), chunk('text', 'world', 'splice', 2, 6), ctx);

    expect(intents).toEqual([]);
    expect(state.accContent).toBe('Hel');
    expect(state.lastTextSnapshotSeq).toBe(1);
    expect(state.turnMetadata.heteroTextSnapshotSeq).toBeUndefined();
    expect(state.resyncSnapshots).toEqual(['text']);
  });

  it('requests a reasoning replace separately', () => {
    const { state } = reduceMainAgent(cold(), chunk('reasoning', 'ng', 'splice', 2, 5), ctx);

    expect(state.accReasoning).toBe('thi');
    expect(state.resyncSnapshots).toEqual(['reasoning']);
  });

  it('applies the full replace that answers it, and stops asking', () => {
    const gapped = reduceMainAgent(cold(), chunk('text', 'world', 'splice', 2, 6), ctx).state;
    const healed = reduceMainAgent(gapped, chunk('text', 'Hello world', 'replace', 3), ctx).state;

    expect(healed.accContent).toBe('Hello world');
    expect(healed.resyncSnapshots).toEqual([]);
    const next = reduceMainAgent(healed, chunk('text', '!', 'splice', 4, 11), ctx).state;
    expect(next.accContent).toBe('Hello world!');
    expect(next.resyncSnapshots).toEqual([]);
  });

  it('does not flag an in-order splice or a stale one', () => {
    const inOrder = reduceMainAgent(cold(), chunk('text', 'lo', 'splice', 2, 3), ctx).state;
    expect(inOrder.accContent).toBe('Hello');
    expect(inOrder.resyncSnapshots ?? []).toEqual([]);

    // Stale (seq <= stored) wins over the gap check: it is a redelivery.
    const stale = reduceMainAgent(cold(), chunk('text', 'x', 'splice', 1, 99), ctx).state;
    expect(stale.resyncSnapshots ?? []).toEqual([]);
  });
});
