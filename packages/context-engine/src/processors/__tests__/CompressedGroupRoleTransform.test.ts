import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import { CompressedGroupRoleTransformProcessor } from '../CompressedGroupRoleTransform';

describe('CompressedGroupRoleTransformProcessor', () => {
  const createContext = (messages: any[]): PipelineContext => ({
    initialState: { messages: [] },
    isAborted: false,
    messages,
    metadata: {},
  });

  it('should transform compressedGroup messages to user messages with wrapped content', async () => {
    const processor = new CompressedGroupRoleTransformProcessor();
    const context = createContext([
      { content: 'Summary of earlier chat', id: 'g1', role: 'compressedGroup' },
    ]);

    const result = await processor.process(context);

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({
      content:
        '<compressed_history_summary>\nSummary of earlier chat\n</compressed_history_summary>',
      id: 'g1',
      role: 'user',
    });
  });

  it('should turn empty or undefined content into an empty string without a wrapper', async () => {
    const processor = new CompressedGroupRoleTransformProcessor();
    const context = createContext([
      { content: '', id: 'g1', role: 'compressedGroup' },
      { id: 'g2', role: 'compressedGroup' },
    ]);

    const result = await processor.process(context);

    expect(result.messages[0]).toMatchObject({ content: '', role: 'user' });
    expect(result.messages[1]).toMatchObject({ content: '', role: 'user' });
  });

  it('should pass non-compressed messages through unchanged', async () => {
    const processor = new CompressedGroupRoleTransformProcessor();
    const messages = [
      { content: 'Hi', id: 'u1', role: 'user' },
      { content: 'Hello', id: 'a1', role: 'assistant' },
      { content: 'Be nice', id: 's1', role: 'system' },
    ];
    const context = createContext(messages);

    const result = await processor.process(context);

    expect(result.messages).toEqual(messages);
  });

  it('should transform only compressedGroup messages in a mixed list and keep order', async () => {
    const processor = new CompressedGroupRoleTransformProcessor();
    const context = createContext([
      { content: 'Summary', id: 'g1', role: 'compressedGroup' },
      { content: 'Next question', id: 'u1', role: 'user' },
      { content: 'Answer', id: 'a1', role: 'assistant' },
    ]);

    const result = await processor.process(context);

    expect(result.messages.map((m) => m.role)).toEqual(['user', 'user', 'assistant']);
    expect(result.messages[0].content).toContain('<compressed_history_summary>');
    expect(result.messages[1].content).toBe('Next question');
    expect(result.messages[2].content).toBe('Answer');
  });

  it('should not mutate the input context', async () => {
    const processor = new CompressedGroupRoleTransformProcessor();
    const context = createContext([{ content: 'Summary', id: 'g1', role: 'compressedGroup' }]);
    const originalMessage = context.messages[0];

    await processor.process(context);

    expect(context.messages[0]).toBe(originalMessage);
    expect(context.messages[0]).toEqual({ content: 'Summary', id: 'g1', role: 'compressedGroup' });
    expect(context.metadata.compressedGroupRoleTransformProcessed).toBeUndefined();
  });

  it('should record the number of transformed messages in metadata', async () => {
    const processor = new CompressedGroupRoleTransformProcessor();
    const context = createContext([
      { content: 'S1', id: 'g1', role: 'compressedGroup' },
      { content: 'Hi', id: 'u1', role: 'user' },
      { content: 'S2', id: 'g2', role: 'compressedGroup' },
    ]);

    const result = await processor.process(context);

    expect(result.metadata.compressedGroupRoleTransformProcessed).toBe(2);
  });

  it('should record zero when there is nothing to transform', async () => {
    const processor = new CompressedGroupRoleTransformProcessor();
    const result = await processor.process(createContext([{ content: 'Hi', role: 'user' }]));

    expect(result.metadata.compressedGroupRoleTransformProcessed).toBe(0);
  });
});
