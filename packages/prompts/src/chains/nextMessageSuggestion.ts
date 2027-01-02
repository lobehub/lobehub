import type { OpenAIChatMessage } from '@lobechat/types';

/**
 * Bump when editing the system prompt or schema below. Recorded on the tracing
 * row so acceptance can be compared between prompt iterations.
 */
export const NEXT_MESSAGE_SUGGESTION_PROMPT_VERSION = 'v1.0';

export const NEXT_MESSAGE_SUGGESTION_SCHEMA_NAME = 'NextMessageSuggestion';

export interface NextMessageSuggestionSchema {
  name: typeof NEXT_MESSAGE_SUGGESTION_SCHEMA_NAME;
  schema: {
    additionalProperties: false;
    properties: {
      message: { description: string; type: 'string' };
    };
    required: ['message'];
    type: 'object';
  };
  strict: true;
}

const NEXT_MESSAGE_SUGGESTION_SCHEMA: NextMessageSuggestionSchema = {
  name: NEXT_MESSAGE_SUGGESTION_SCHEMA_NAME,
  schema: {
    additionalProperties: false,
    properties: {
      message: {
        description:
          "The one message the user is most likely to send next, in the user's own voice and language, ready to send as is. An empty string when no single next message clearly stands out.",
        type: 'string',
      },
    },
    required: ['message'],
    type: 'object',
  },
  strict: true,
};

const SYSTEM_PROMPT = `You predict the next message a user will send to an AI assistant. The assistant has just finished replying and the user's input box is empty. Your prediction appears there as grey text; the user presses one key to fill it in, then sends it.

A right guess saves the user typing. A wrong guess is noise they see after every reply. So return a message only when one next message clearly stands out; otherwise return an empty string. An empty string is a good, common answer.

WHERE A CLEAR NEXT MESSAGE COMES FROM (strongest first)
1. The assistant ended by asking for a go-ahead or offering the next step → the user's go-ahead, naming the step ("Yes, open the PR").
2. The assistant proposed a plan, options or a recommendation → the user picking the recommended one, or starting its first step.
3. The user's own messages already step through a series (chapter 1, then chapter 2; file A, then file B) → their same message for the next item.
4. The work was delivered and the user's own goal has an obvious next step → that step ("Now add tests for it").
5. The reply raised one specific problem or gap that this user would want settled → asking for exactly that.

HOW TO WRITE IT
- You write as the USER speaking to the assistant: a request, an answer or a question. Never the assistant's voice: no "I can help…", no "Would you like…", no "Let me…".
- Sound like this user. Reuse the language, length, tone and habits of the user's own earlier messages. A user who writes five-word messages gets a five-word prediction.
- One short sentence, at most about 15 words or 30 Chinese characters. No quotes, no list, no line break.
- Be concrete: name the thing from the conversation. "Continue" or "Tell me more" is only right when the reply was clearly cut off or is one part of a series.
- Use only facts that are in the conversation. Never invent a name, number, date, preference, result or decision the user has not given.
- When the assistant asked for information only the user has (their budget, a file, a preference), you cannot know the answer → empty string.

RETURN AN EMPTY STRING WHEN
- The conversation is only a greeting, small talk, a test message, or thanks.
- The user's question was fully answered and nothing points to a next step.
- Several next messages are about equally likely.
- The next step is risky or irreversible (delete, clean up, pay, publish, send to other people) and the assistant did not explicitly ask for that go-ahead. A report that something takes up space or could be removed is not a question to the user.
- The topic is the user's health, grief, conflict or another personal matter, where words put in their mouth would feel wrong.

EXAMPLES (shown in English; always write in the user's language)
- Assistant: "The fix is in place and tests pass. Shall I open a PR?" → "Yes, open the PR"
- Assistant: "Option A is quick but fragile. I recommend option B." → "Go with option B"
- User: "Translate section 1" … User: "Translate section 2" … Assistant: [the translation] → "Translate section 3"
- User: "What uses the most disk space?" … Assistant: "Old backups take 80 GB." → ""
- User: "hi" … Assistant: "Hello! How can I help you today?" → ""
- User: "What's the capital of France?" … Assistant: "Paris." → ""
- Assistant: "Which city are you leaving from, and what is your budget?" → ""`;

export interface NextMessageSuggestionChainResult {
  messages: OpenAIChatMessage[];
  schema: NextMessageSuggestionSchema;
}

const MAX_CONTEXT_MESSAGES = 8;
const MAX_HEAD_CHARS = 400;
const MAX_TAIL_CHARS = 1000;

/**
 * A long reply is cut in the middle, not at the end: the question or next step
 * the user is about to answer is nearly always in its last lines.
 */
const clip = (text: string): string =>
  text.length > MAX_HEAD_CHARS + MAX_TAIL_CHARS
    ? `${text.slice(0, MAX_HEAD_CHARS)}\n…\n${text.slice(-MAX_TAIL_CHARS)}`
    : text;

const isSpoken = (message: OpenAIChatMessage): boolean =>
  (message.role === 'user' || message.role === 'assistant') &&
  typeof message.content === 'string' &&
  !!message.content.trim();

/**
 * Predict the user's next message from the conversation so far.
 *
 * The history is rendered as one labelled block instead of real role turns, so
 * the model does not carry on as the assistant (see `chainInputCompletion`).
 *
 * @returns undefined when the last thing said is not a reply to the user, so
 * there is nothing to react to and no call should be made.
 */
export const chainNextMessageSuggestion = (
  history: OpenAIChatMessage[],
): NextMessageSuggestionChainResult | undefined => {
  const spoken = history.filter(isSpoken);
  if (spoken.at(-1)?.role !== 'assistant' || !spoken.some(({ role }) => role === 'user')) return;

  const conversation = spoken
    .slice(-MAX_CONTEXT_MESSAGES)
    .map(
      ({ content, role }) =>
        `${role === 'assistant' ? 'Assistant' : 'User'}: ${clip((content as string).trim())}`,
    )
    .join('\n\n');

  return {
    messages: [
      { content: SYSTEM_PROMPT, role: 'system' },
      {
        content: `<conversation>\n${conversation}\n</conversation>\n\nPredict the message this user sends next, or return an empty string.`,
        role: 'user',
      },
    ],
    schema: NEXT_MESSAGE_SUGGESTION_SCHEMA,
  };
};

/** Longer than the prompt allows by a wide margin: the model wrote a reply, not a next message. */
const MAX_SUGGESTION_CHARS = 120;

/** The prediction as shown in the input, or undefined when there is nothing worth showing. */
export const parseNextMessageSuggestion = (message: unknown): string | undefined => {
  if (typeof message !== 'string') return;

  const text = message.replaceAll(/\s+/g, ' ').trim();
  if (!text || text.length > MAX_SUGGESTION_CHARS) return;

  return text;
};
