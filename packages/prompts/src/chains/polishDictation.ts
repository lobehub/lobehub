import type { ChatStreamPayload } from '@lobechat/types';

/**
 * Speech recognition closes a sentence at every pause, so thinking aloud leaves
 * a run of fragments ending in full stops. This repunctuates the transcript
 * into whole sentences without touching a single word; callers reject any
 * result whose words differ (see `isPunctuationOnlyEdit`).
 */
export const chainPolishDictation = (transcript: string): Partial<ChatStreamPayload> => ({
  messages: [
    {
      content: `You fix the punctuation of a speech-to-text transcript. The recognizer ended a sentence at every pause, so one thought is often split into fragments separated by full stops.

Rules:
- Join fragments that belong to the same sentence; use commas or no punctuation where the speaker only paused
- Keep every character other than punctuation exactly as given: do not add, remove, reorder, correct or translate any word, filler word or number
- Keep the original language and spacing between words
- Output ONLY the repunctuated transcript, nothing else`,
      role: 'system',
    },
    {
      content: transcript,
      role: 'user',
    },
  ],
  temperature: 0,
});
