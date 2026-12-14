/** Sentence-ending marks a recognizer inserts at pauses. */
const SENTENCE_BREAK = /[.!?。！？]/g;
const PUNCTUATION_OR_SPACE = /[\p{P}\s]/gu;

const wordsOnly = (text: string) => text.replaceAll(PUNCTUATION_OR_SPACE, '');

/** Only transcripts split into several sentences are worth a model call. */
export const shouldPolishDictation = (text: string) =>
  text.length <= 4000 && (text.match(SENTENCE_BREAK)?.length ?? 0) >= 2;

/**
 * The model may only move punctuation. Any change to the words themselves —
 * a "corrected" term, a dropped filler, an added explanation — throws the
 * result away and the user keeps exactly what they said.
 */
export const isPunctuationOnlyEdit = (original: string, polished: string) =>
  polished.trim().length > 0 && wordsOnly(original) === wordsOnly(polished);
