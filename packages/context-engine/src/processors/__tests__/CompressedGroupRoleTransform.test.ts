import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import {
  COMPRESSED_HISTORY_PREAMBLE,
  CompressedGroupRoleTransformProcessor,
} from '../CompressedGroupRoleTransform';

describe('CompressedGroupRoleTransformProcessor', () => {
  const createContext = (messages: any[]): PipelineContext => ({
    initialState: { messages: [] },
    isAborted: false,
    messages,
    metadata: {},
  });

  it('frames the summary as an earlier-history snapshot in a user message', async () => {
    const processor = new CompressedGroupRoleTransformProcessor();
    const context = createContext([
      { content: 'Summary of earlier chat', id: 'g1', role: 'compressedGroup' },
    ]);

    const result = await processor.process(context);

    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatchObject({
      content: [
        '<compressed_history_summary>',
        COMPRESSED_HISTORY_PREAMBLE,
        '',
        '<summary>',
        'Summary of earlier chat',
        '</summary>',
        '</compressed_history_summary>',
      ].join('\n'),
      id: 'g1',
      role: 'user',
    });
    expect(COMPRESSED_HISTORY_PREAMBLE).toContain('not a new message from the user');
  });

  it('lists the resources from metadata after the summary, outside the summary text', async () => {
    const processor = new CompressedGroupRoleTransformProcessor();
    const context = createContext([
      {
        content: 'Summary',
        id: 'g1',
        metadata: {
          resources: {
            modifiedFiles: ['/repo/src/b.ts'],
            readFiles: ['/repo/src/a.ts'],
            skills: ['pdf'],
            urls: ['https://example.com/doc'],
          },
        },
        role: 'compressedGroup',
      },
    ]);

    const result = await processor.process(context);
    const content = result.messages[0].content as string;

    expect(content.indexOf('</summary>')).toBeLessThan(content.indexOf('<earlier_resources>'));
    expect(content).toContain('Files read:\n- /repo/src/a.ts');
    expect(content).toContain('Files modified:\n- /repo/src/b.ts');
    expect(content).toContain('Web pages:\n- https://example.com/doc');
    expect(content).toMatch(/Skills activated \([^)]*\):\n- pdf/);
    expect(content.endsWith('</earlier_resources>\n</compressed_history_summary>')).toBe(true);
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
