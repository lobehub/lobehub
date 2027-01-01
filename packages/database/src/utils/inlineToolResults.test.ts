import { describe, expect, it } from 'vitest';

import { selectInlineToolResults } from './inlineToolResults';

const assistant = { id: 'call', threadId: null, tools: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] };
const item = (
  id: string,
  toolCallId: string,
  parentId = 'call',
  threadId: string | null = null,
) => ({ id, parentId, role: 'tool', threadId, toolCallId });
const a = item('one', 'a');
const b = item('two', 'b');
const child = item('three', 'c', a.id);

describe('inline results in the selected exchange', () => {
  it('retains the spine and adds only authorized descendants in parent-first order', () => {
    const rows = [
      child,
      b,
      a,
      item('foreign', 'c', 'other'),
      item('other', 'b', 'call', 'thread'),
      item('stale', 'q'),
    ];
    expect(selectInlineToolResults(assistant, [], rows)).toEqual([b, a, child]);
    expect(selectInlineToolResults(assistant, [a], rows)).toEqual([b, child]);
    expect(selectInlineToolResults(assistant, [a, child], rows)).toEqual([b]);
  });
  it('omits ambiguous results with their descendants and honors a declared target', () => {
    const rows = [a, child, b, item('rival', 'a')];
    expect(selectInlineToolResults(assistant, [], rows)).toEqual([b]);
    const pinned = {
      ...assistant,
      tools: [{ id: 'a', result_msg_id: 'one' }, { id: 'b' }, { id: 'c' }],
    };
    expect(selectInlineToolResults(pinned, [], rows)).toEqual([a, b, child]);
    expect(selectInlineToolResults(pinned, [], rows.slice(1))).toEqual([b]);
  });
  it('does not bridge a different branch, non-tool row or missing call', () => {
    const rows = [
      { ...a, role: 'user' },
      child,
      item('four', 'b', 'missing'),
      item('foreign', 'a', 'call', 'other'),
      item('root', 'a', 'root'),
    ];
    expect(selectInlineToolResults(assistant, [], rows)).toEqual([]);
    expect(selectInlineToolResults(assistant, [{ ...a, threadId: 'other' }], [b])).toEqual([]);
  });
  it.each([null, [], [null], [{ id: '' }], [{ id: 'a' }, { id: 'a' }]].map((tools) => ({ tools })))(
    'requires stable, unique declarations (%j)',
    ({ tools }) => {
      expect(selectInlineToolResults({ ...assistant, tools }, [], [a])).toEqual([]);
    },
  );
});
