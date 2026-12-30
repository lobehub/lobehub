import {
  applyTextSnapshot,
  isSequencedSnapshot,
  spliceHasGap,
} from '@lobechat/heterogeneous-agents/textSnapshot';

interface SnapshotChunk {
  content?: string;
  reasoning?: string;
  snapshotMode?: 'replace' | 'splice';
  snapshotOffset?: number;
  snapshotSeq?: number;
}

interface StoredMessage {
  content?: string;
  reasoning?: { content?: string } | null;
}

/**
 * Text after one `replace` or `splice` snapshot of a main-agent message.
 *
 * A `splice` carries only what changed from `snapshotOffset` on. When this
 * tab never saw the text before that offset (a reload or reconnect in the
 * middle of an answer, after the stream's history was trimmed), that text is
 * the persisted message: the server writes a batch before it publishes it, so
 * the row already covers the offset. The store copy is tried first, then one
 * refetch. A `splice` that still has a gap resolves to `undefined` (dropped):
 * appending its suffix to a shorter base would display text with a hole, and
 * the next `replace` or the final refetch corrects the text anyway.
 */
export const applyStreamedSnapshot = async (
  data: SnapshotChunk,
  field: 'content' | 'reasoning',
  accumulated: string,
  source: {
    messageId: string;
    readStored: (messageId: string) => StoredMessage | undefined;
    refetch: () => Promise<unknown>;
  },
): Promise<string | undefined> => {
  const content = (field === 'content' ? data.content : data.reasoning) ?? '';
  if (data.snapshotMode !== 'splice') return content;

  const offset = data.snapshotOffset as number;
  let base = accumulated;
  if (spliceHasGap(base, offset)) {
    const read = () => {
      const message = source.readStored(source.messageId);
      return (field === 'content' ? message?.content : message?.reasoning?.content) ?? '';
    };
    let stored = read();
    if (stored.length < offset) {
      await source.refetch().catch(console.error);
      stored = read();
    }
    if (stored.length > base.length) base = stored;
    if (spliceHasGap(base, offset)) return undefined;
  }
  return applyTextSnapshot(base, { content, mode: 'splice', offset });
};

type SnapshotSource = Parameters<typeof applyStreamedSnapshot>[3];
type SnapshotField = 'content' | 'reasoning';

/**
 * Per-handler snapshot state for main-agent text and reasoning: the seq guard
 * plus the splice/replace application.
 *
 * Seqs are operation-monotonic (the producer never resets them across
 * messages), so they are NOT reset on stream boundaries; a seq at or below the
 * last applied one is a redelivered duplicate.
 *
 * `apply` resolves to the next accumulated text, or `undefined` when the chunk
 * must not change it: a redelivered snapshot, a splice whose gap could not be
 * filled from the store, or a `splice` without a valid
 * `snapshotOffset` / `snapshotSeq`. The latter is dropped instead of appended
 * as a plain delta, because a splice is not a delta and appending a suffix
 * that overlaps the text already shown duplicates it.
 */
export const createSnapshotApplier = (getSource: () => SnapshotSource) => {
  const lastSeq: Record<SnapshotField, number> = { content: 0, reasoning: 0 };

  return {
    apply: (
      data: SnapshotChunk & { snapshotMode?: string },
      field: SnapshotField,
      accumulated: string,
    ): string | undefined | Promise<string | undefined> => {
      const text = (field === 'content' ? data.content : data.reasoning) ?? '';
      if (!isSequencedSnapshot(data)) {
        if (data.snapshotMode === 'splice') return undefined;
        return accumulated + text;
      }
      const seq = data.snapshotSeq as number;
      if (seq <= lastSeq[field]) return undefined;
      const previous = lastSeq[field];
      lastSeq[field] = seq;
      const result = applyStreamedSnapshot(data, field, accumulated, getSource());
      // A splice dropped for a gap is not applied: let a redelivery of this seq
      // retry once the row catches up (an applied seq stays ignored).
      return result.then((next) => {
        if (next === undefined && lastSeq[field] === seq) lastSeq[field] = previous;
        return next;
      });
    },
  };
};
