// cspell:ignore tokenx cyrb
import { estimateTokenCount } from 'tokenx';

/**
 * Shorter texts skip the memo: `tokenx` on them costs about as much as the lookup.
 */
const MEMO_MIN_LENGTH = 256;
/** Entries kept. Each holds a short key and a number, not the text. */
const MEMO_MAX_ENTRIES = 50_000;

/**
 * 53-bit hash of a string (cyrb53). One pass of `charCodeAt`, about 30 times
 * cheaper than `tokenx`'s regex scan of the same text.
 */
const hashText = (text: string): number => {
  let h1 = 0xde_ad_be_ef;
  let h2 = 0x41_c6_ce_57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2_654_435_761);
    h2 = Math.imul(h2 ^ ch, 1_597_334_677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2_246_822_507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3_266_489_909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2_246_822_507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3_266_489_909);

  return 4_294_967_296 * (2_097_151 & h2) + (h1 >>> 0);
};

/** Least-recently-used memo: `Map` keeps insertion order, a hit re-inserts. */
const memo = new Map<string, number>();

const estimateLongText = (text: string): number => {
  const key = `${text.length}:${hashText(text)}`;
  const cached = memo.get(key);
  if (cached !== undefined) {
    memo.delete(key);
    memo.set(key, cached);
    return cached;
  }

  const count = estimateTokenCount(text);
  memo.set(key, count);
  if (memo.size > MEMO_MAX_ENTRIES) memo.delete(memo.keys().next().value!);

  return count;
};

/**
 * Heuristic token count of a text, from `tokenx`. It is tokenizer-agnostic:
 * compared with provider-reported usage it runs close for GPT- and
 * DeepSeek-family models and roughly 30–40% low for Claude, so treat it as an
 * estimate, never as billing. `resolveInputTokenRatio` converts it to a model's tokens.
 *
 * Counts of longer texts are memoized by content. An agent step estimates the
 * whole conversation several times (attachment budget, request payload,
 * compression check), and the next step does it again with one more turn;
 * `tokenx` costs 60–85 ms per MB, so a few-MB conversation blocked the event
 * loop for seconds every step. With the memo each text is scanned once.
 */
export const estimateTextTokens = (text: string | undefined | null): number => {
  if (!text) return 0;

  return text.length < MEMO_MIN_LENGTH ? estimateTokenCount(text) : estimateLongText(text);
};

/** {@link estimateTextTokens} of a value, JSON-serialized unless it is a string. */
export const estimateSerializableTokens = (value: unknown): number => {
  if (value === undefined || value === null) return 0;

  return estimateTextTokens(typeof value === 'string' ? value : JSON.stringify(value));
};

/** Clears the {@link estimateTextTokens} memo. For tests. */
export const resetTextTokenMemo = (): void => {
  memo.clear();
};
