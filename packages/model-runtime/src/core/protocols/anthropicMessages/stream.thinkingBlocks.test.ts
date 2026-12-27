import { describe, expect, it, vi } from 'vitest';

import { createReadableStream } from '../../streams/utils';
import { AnthropicStream } from './stream';

const thinkingBlock = (index: number, text: string, signature: string) => [
  {
    content_block: { signature: '', thinking: '', type: 'thinking' },
    index,
    type: 'content_block_start',
  },
  { delta: { thinking: text, type: 'thinking_delta' }, index, type: 'content_block_delta' },
  { delta: { signature, type: 'signature_delta' }, index, type: 'content_block_delta' },
  { index, type: 'content_block_stop' },
];

const redactedBlock = (index: number) => [
  {
    content_block: { data: 'encrypted', type: 'redacted_thinking' },
    index,
    type: 'content_block_start',
  },
  { index, type: 'content_block_stop' },
];

const storedReasoning = async (blocks: object[], model = 'claude-opus-5-6') => {
  const onCompletion = vi.fn();
  const stream = AnthropicStream(
    createReadableStream([
      {
        message: { id: 'msg_1', usage: { input_tokens: 1, output_tokens: 1 } },
        type: 'message_start',
      },
      ...blocks,
      { delta: { stop_reason: 'end_turn' }, type: 'message_delta', usage: { output_tokens: 9 } },
      { type: 'message_stop' },
    ]),
    { callbacks: { onCompletion }, payload: { model } },
  );
  await new Response(stream).text();

  return onCompletion.mock.calls[0][0].reasoning;
};

describe('AnthropicStream thinking blocks', () => {
  it('keeps the signature of a reply with one thinking block', async () => {
    expect(await storedReasoning(thinkingBlock(0, 'Only.', 'sig-1'))).toMatchObject({
      content: 'Only.',
      signature: 'sig-1',
    });
  });

  // One stored text cannot carry two signatures; replaying it under either one is a 400.
  it('stores no signature for a reply with several thinking blocks', async () => {
    const reasoning = await storedReasoning([
      ...thinkingBlock(0, 'First. ', 'sig-1'),
      ...thinkingBlock(1, 'Second.', 'sig-2'),
    ]);

    expect(reasoning.content).toBe('First. Second.');
    expect(reasoning.signature).toBeFalsy();
  });

  it('withdraws the signature when a redacted block is in the reply', async () => {
    const after = await storedReasoning([
      ...thinkingBlock(0, 'First.', 'sig-1'),
      ...redactedBlock(1),
    ]);
    const before = await storedReasoning([
      ...redactedBlock(0),
      ...thinkingBlock(1, 'Last.', 'sig-2'),
    ]);

    expect(after.signature).toBeFalsy();
    expect(before.signature).toBeFalsy();
  });

  it('handles blocks that arrive whole with their signature', async () => {
    const whole = (index: number, thinking: string, signature: string) => ({
      content_block: { signature, thinking, type: 'thinking' },
      index,
      type: 'content_block_start',
    });
    const reasoning = await storedReasoning([
      whole(0, 'First. ', 'sig-1'),
      whole(1, 'Second.', 'sig-2'),
    ]);

    expect(reasoning.content).toBe('First. Second.');
    expect(reasoning.signature).toBeFalsy();
  });

  it('recognizes a Claude model a relay renamed', async () => {
    const reasoning = await storedReasoning(
      [...thinkingBlock(0, 'One.', 'sig-1'), ...thinkingBlock(1, 'Two.', 'sig-2')],
      'aws-claude-opus-5-5',
    );
    expect(reasoning?.signature).toBeFalsy();
  });

  it('leaves other models on the Anthropic protocol alone', async () => {
    const reasoning = await storedReasoning(
      [...thinkingBlock(0, 'First. ', 'sig-1'), ...thinkingBlock(1, 'Second.', 'sig-2')],
      'deepseek-v4-pro',
    );

    expect(reasoning.signature).toBe('sig-2');
  });
});
