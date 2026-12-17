/**
 * Text/reasoning snapshot semantics shared by the CLI producer, the server
 * reducers and the Web renderer.
 *
 * `lh hetero exec` turns token deltas into idempotent snapshots so a batch the
 * server sees twice (tRPC retry, even on a cold replica with empty in-memory
 * latches) cannot duplicate text:
 *
 * - `replace`: `content` is the WHOLE message so far.
 * - `splice`: `content` replaces everything from `snapshotOffset` on, so
 *   `text = text.slice(0, offset) + content`. Applying it twice yields the same
 *   text, but a request only carries what is new since the previous snapshot.
 *   A full `replace` per round trip made ingest, Postgres and Redis bytes grow
 *   with the square of the answer length (22 KB answer: 2.8 MB at one request
 *   per 300 ms).
 *
 * `splice` is a separate mode on purpose: a receiver that predates it only
 * understands `replace` and appends anything else as a plain delta, which for
 * an in-order `splice` (offset == current length) is still the right text.
 * Only a redelivery would duplicate there, which is why the producer uses it
 * once the server has advertised {@link HETERO_TEXT_SPLICE_CAPABILITY}.
 */

/** Advertised in the `heteroIngest` ack by servers that apply `splice` snapshots. */
export const HETERO_TEXT_SPLICE_CAPABILITY = 'text-splice';

/** A snapshot stream of one message; the unit a server asks the producer to resend whole. */
export type HeteroResyncChannel = 'reasoning' | 'text';

export type HeteroTextSnapshotMode = 'replace' | 'splice';

/** True when `data` carries a replay-safe snapshot this receiver can apply. */
export const isSequencedSnapshot = (data: {
  snapshotMode?: unknown;
  snapshotOffset?: unknown;
  snapshotSeq?: unknown;
}): boolean => {
  if (typeof data.snapshotSeq !== 'number') return false;
  if (data.snapshotMode === 'replace') return true;
  return (
    data.snapshotMode === 'splice' &&
    typeof data.snapshotOffset === 'number' &&
    Number.isInteger(data.snapshotOffset) &&
    data.snapshotOffset >= 0
  );
};

/** True when a `splice` starts beyond a text of `length`, i.e. text before it is missing. */
export const spliceGapAtLength = (length: number, offset: number): boolean => offset > length;

/** True when a `splice` starts beyond `previous`, i.e. text before it is missing. */
export const spliceHasGap = (previous: string, offset: number): boolean =>
  spliceGapAtLength(previous.length, offset);

/**
 * Apply a snapshot to the text accumulated so far. A `splice` starting beyond
 * the end (a gap the receiver cannot repair itself) appends instead of
 * padding, so it never throws or drops the new text.
 */
export const applyTextSnapshot = (
  previous: string,
  snapshot: { content: string; mode: HeteroTextSnapshotMode; offset?: number },
): string => {
  if (snapshot.mode === 'replace') return snapshot.content;
  const at = Math.min(Math.max(0, snapshot.offset ?? 0), previous.length);
  return previous.slice(0, at) + snapshot.content;
};
