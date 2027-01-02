import { describe, expect, it } from 'vitest';

import { ClaudeCodeStreamedOutput } from './streamedOutput';

const textDelta = (text: string) => ({ event: { delta: { text, type: 'text_delta' } } });

describe('ClaudeCodeStreamedOutput', () => {
  it('forgets the deltas of a block once that block has arrived', () => {
    const output = new ClaudeCodeStreamedOutput();
    output.readDelta(textDelta('Same words.'), 'm1');

    expect(output.readBlocks('m1', { reasoning: '', text: 'Same words.' })).toEqual([]);
    // A later block of the message that was not streamed is new output, even
    // when it starts with the same words.
    expect(output.readBlocks('m1', { reasoning: '', text: 'Same words.' })).toEqual([
      { chunkType: 'text', content: 'Same words.' },
    ]);
  });
});
