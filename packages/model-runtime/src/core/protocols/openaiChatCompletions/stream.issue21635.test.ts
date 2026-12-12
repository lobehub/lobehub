import { describe, expect, it } from 'vitest';

import { createReadableStream, readStreamChunk } from '../../streams/utils';
import { OpenAIStream } from './stream';

/**
 * Regression cases for https://github.com/lobehub/lobehub/issues/21635
 *
 * A literal `<think>` / `</think>` in the middle of an answer (prose or a code
 * block) must stay answer text and must not flip the fallback parser into
 * reasoning mode. Only a leading tag opens the fallback block, and non-empty
 * native reasoning closes and locks it.
 */

type Delta = { content?: string | null; reasoning_content?: string | null };

const toChunks = (deltas: Delta[]) =>
  deltas.map((delta, i) => ({
    choices: [{ delta, finish_reason: null, index: 0, logprobs: null }],
    created: 1_737_563_070 + i,
    id: '1',
    model: 'test-model',
    object: 'chat.completion.chunk',
  }));

/** Parse the SSE protocol output into `{ event, data }` pairs. */
const collect = async (deltas: Delta[]) => {
  const raw = (await readStreamChunk(OpenAIStream(createReadableStream(toChunks(deltas))))).join(
    '',
  );

  return raw
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const lines = block.split('\n');
      const event = lines.find((l) => l.startsWith('event: '))!.slice('event: '.length);
      const data = JSON.parse(lines.find((l) => l.startsWith('data: '))!.slice('data: '.length));
      return { data, event };
    });
};

const joinBy = (events: { data: any; event: string }[], type: string) =>
  events
    .filter((e) => e.event === type)
    .map((e) => e.data)
    .join('');

// The exact snippet from the v2.3.9 report, streamed token by token the way
// OpenAI-compatible endpoints deliver it (the tag arrives as its own token).
const REGEX_LINE = String.raw`const clean = raw.replace(/<think>[\s\S]*?<\/think>/g, '');`;
const CODE_BLOCK_TOKENS = [
  'To strip the reasoning block, use:\n\n',
  '```js\n',
  'const clean = raw.replace(/',
  '<think>',
  String.raw`[\s\S]*?`,
  String.raw`<\/think>`,
  "/g, '');\n",
  '```\n\n',
  'The rest of the answer must stay visible.',
];
const CODE_BLOCK_ANSWER = CODE_BLOCK_TOKENS.join('');

describe('OpenAIStream literal think tags (issue #21635)', () => {
  it('keeps the v2.3.9 code-block regex repro entirely in the text channel', async () => {
    const events = await collect(CODE_BLOCK_TOKENS.map((content) => ({ content })));

    expect(events.map((e) => e.event)).toEqual(CODE_BLOCK_TOKENS.map(() => 'text'));
    expect(joinBy(events, 'reasoning')).toBe('');
    expect(joinBy(events, 'text')).toBe(CODE_BLOCK_ANSWER);
    expect(joinBy(events, 'text')).toContain(REGEX_LINE);
  });

  it('keeps a literal </think> inside a code block as text', async () => {
    const tokens = [
      'Split on the closing tag:\n\n```ts\n',
      "const [, answer] = raw.split('",
      '</think>',
      "');\n```\n",
      'Done.',
    ];
    const events = await collect(tokens.map((content) => ({ content })));

    expect(events.every((e) => e.event === 'text')).toBe(true);
    expect(joinBy(events, 'text')).toBe(tokens.join(''));
  });

  it('keeps literal tags in prose (whole tag pair inside one delta) as text', async () => {
    const tokens = [
      'Models often wrap reasoning in ',
      '<think>...</think>',
      ' tags. ',
      'Next step.',
    ];
    const events = await collect(tokens.map((content) => ({ content })));

    expect(events.every((e) => e.event === 'text')).toBe(true);
    expect(joinBy(events, 'text')).toBe(tokens.join(''));
  });

  it('still parses a genuine leading <think> block, then keeps a later literal tag as text', async () => {
    const events = await collect([
      { content: '<think>' },
      { content: 'plan the answer' },
      { content: '</think>' },
      { content: 'Use ' },
      { content: '<think>' },
      { content: ' as a delimiter.' },
    ]);

    expect(joinBy(events, 'reasoning')).toBe('plan the answer');
    expect(joinBy(events, 'text')).toBe('Use <think> as a delimiter.');
  });

  it('lets native reasoning_content take over and keeps the later code-block regex as text', async () => {
    const events = await collect([
      { content: '', reasoning_content: 'native thinking' },
      { content: null, reasoning_content: ' continues' },
      ...CODE_BLOCK_TOKENS.map((content) => ({ content })),
    ]);

    expect(joinBy(events, 'reasoning')).toBe('native thinking continues');
    expect(joinBy(events, 'text')).toBe(CODE_BLOCK_ANSWER);
  });

  it('closes an open fallback block when native reasoning arrives and never re-enters it', async () => {
    const events = await collect([
      { content: '<think>fallback reasoning' },
      { reasoning_content: 'native reasoning' },
      { content: 'Answer with literal ' },
      { content: '<think>' },
      { content: ' and ' },
      { content: '</think>' },
    ]);

    expect(joinBy(events, 'reasoning')).toBe('fallback reasoningnative reasoning');
    expect(joinBy(events, 'text')).toBe('Answer with literal <think> and </think>');
  });

  it('ignores a zero-width prefix when detecting the leading <think>', async () => {
    const events = await collect([
      { content: '\u200B\n<think>' },
      { content: 'hidden plan' },
      { content: '</think>Visible answer' },
    ]);

    // The prefix noise itself may ride along in the reasoning channel; what matters is
    // that the block is detected, the tags are stripped and the answer stays text.
    expect(joinBy(events, 'reasoning').replace(/^[\s\u200B]+/, '')).toBe('hidden plan');
    expect(joinBy(events, 'text')).toBe('Visible answer');
    expect(events.some((e) => String(e.data).includes('think>'))).toBe(false);
  });

  it('does not let an empty reasoning_content placeholder lock or open the fallback', async () => {
    // Empty placeholder must not lock the state to "text": a leading <think> still opens the block.
    const leading = await collect([
      { content: '', reasoning_content: '' },
      { content: '<think>plan' },
      { content: '</think>answer' },
    ]);
    expect(joinBy(leading, 'reasoning')).toBe('plan');
    expect(joinBy(leading, 'text')).toBe('answer');

    // ...and it must not open the block either: a mid-answer literal stays text.
    const literal = await collect([
      { content: null, reasoning_content: '' },
      { content: 'Answer ' },
      { content: '<think>' },
      { content: ' literal' },
    ]);
    expect(joinBy(literal, 'reasoning')).toBe('');
    expect(joinBy(literal, 'text')).toBe('Answer <think> literal');
  });
});
