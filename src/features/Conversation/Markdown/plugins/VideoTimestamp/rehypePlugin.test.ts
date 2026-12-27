import { describe, expect, it } from 'vitest';

import { findVideoCitation, rehypeVideoTimestamp } from './rehypePlugin';

const citation = { chunkId: 'c1', endTime: 1851.64, fileId: 'file_a', startTime: 1821.7 };
const answer = { id: 'a', parentId: 't', role: 'assistant' };
const result = {
  id: 't',
  parentId: 'u',
  role: 'tool',
  plugin: { apiName: 'searchKnowledgeBase', identifier: 'builtin-knowledge-base' },
  pluginState: { videoCitations: [citation] },
};

const find = (text: string, tools: unknown[] = [result]) => {
  const messages = [answer, ...tools, { id: 'u', role: 'user', parentId: 'old' }] as any[];
  return findVideoCitation(text, 'a', (id) => messages.find((item) => item.id === id));
};

describe('answer video timestamps', () => {
  it.each(['lobe-knowledge-base', 'lobe-agent-documents'])(
    'resolves only knowledge search citations from %s',
    (identifier) => {
      const plugin = { ...result.plugin, identifier };
      expect(find('30:21', [{ ...result, plugin }])).toEqual(citation);
      expect(
        find('30:21', [{ ...result, plugin: { ...plugin, apiName: 'listDocuments' } }]),
      ).toBeUndefined();
    },
  );

  it('resolves only real search hits from this turn, including rounded display seconds', () => {
    expect(find('00:30:21–00:30:52')).toEqual(citation);
    expect(find('30:21 - 30:52')).toEqual(citation);
    expect(find('30:21')).toEqual(citation);
    expect(find('30:21–31:59')).toBeUndefined();
    expect(find('30:22')).toBeUndefined();
    expect(
      find('30:21', [{ ...result, plugin: { ...result.plugin, identifier: 'unrelated' } }]),
    ).toBeUndefined();
    expect(
      find('30:21', [
        { ...result, id: 'old' },
        { ...result, pluginState: {} },
      ]),
    ).toBeUndefined();
  });

  it('resolves only the matching sibling tool call in a parallel execution', () => {
    const parent = { id: 'batch', role: 'assistant', tools: [{ id: 'search' }, { id: 'other' }] };
    const messages = [{ ...answer, parentId: 'batch' }, parent] as any[];
    const resolve = (parentId: string) =>
      findVideoCitation(
        '30:21',
        'a',
        (id) => messages.find((m) => m.id === id),
        (callId) =>
          callId === 'search' ? ({ ...result, parentId, tool_call_id: callId } as any) : undefined,
      );
    expect(resolve('batch')).toEqual(citation);
    expect(resolve('unrelated')).toBeUndefined();
  });

  it('ignores an incomplete renderer node and fails closed on a missing message', () => {
    expect(findVideoCitation(undefined, 'a', () => undefined)).toBeUndefined();
    expect(findVideoCitation('30:21', 'missing', () => undefined)).toBeUndefined();
  });

  it('does not guess between multiple videos with the same times', () => {
    expect(
      find('30:21', [
        {
          ...result,
          pluginState: { videoCitations: [citation, { ...citation, fileId: 'file_b' }] },
        },
      ]),
    ).toBeUndefined();
  });

  it.each(['lesson.mp4', 'lesson.webm', undefined])(
    'matches a raw tool result for %s before projection',
    (fileName) => {
      const chunk = {
        fileId: 'file_a',
        id: 'c1',
        metadata: { startTime: 1821.7, endTime: 1851.64 },
        fileName,
      };
      expect(find('00:30:21–00:30:52', [{ ...result, pluginState: { chunks: [chunk] } }])).toEqual(
        citation,
      );
    },
  );

  it('rewrites time ranges in prose but leaves links and code blocks intact', () => {
    const text = { type: 'text', value: 'See [00:30:21–00:30:52] and 04:52.' };
    const node = (tagName: string) => ({
      children: [{ ...text }],
      properties: {},
      tagName,
      type: 'element',
    });
    const children = ['p', 'a', 'pre'].map(node);
    rehypeVideoTimestamp()({ type: 'root', children } as any);
    expect(children[0].children.map((child: any) => child.tagName ?? child.value)).toEqual([
      'See [',
      'video-timestamp',
      '] and ',
      'video-timestamp',
      '.',
    ]);
    expect(children[1].children).toEqual([text]);
    expect(children[2].children).toEqual([text]);
  });
});
