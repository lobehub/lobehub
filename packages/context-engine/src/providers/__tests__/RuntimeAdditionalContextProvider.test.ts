import type { RuntimeAdditionalContextFragment } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import { RuntimeAdditionalContextProvider } from '../RuntimeAdditionalContextProvider';

const createContext = (): PipelineContext => ({
  initialState: { messages: [], model: 'test-model', provider: 'test-provider' },
  isAborted: false,
  messages: [{ content: 'Hello', role: 'user' }],
  metadata: { maxTokens: 4000, model: 'test-model' },
});

describe('RuntimeAdditionalContextProvider', () => {
  it('renders ordered sections with format-specific escaping', async () => {
    const fragments: RuntimeAdditionalContextFragment[] = [
      {
        content: {
          sections: [
            { format: 'json', tag: 'data', value: { markup: '<value>' } },
            { format: 'compact_json', tag: 'tools', value: ['read', 'write'] },
            { format: 'text', tag: 'instruction', value: 'Use <data> & finish.' },
          ],
          type: 'sections',
        },
        placement: 'virtual_tail',
        wrapper: {
          attributes: { label: 'a"<&>' },
          tag: 'context',
        },
      },
      {
        content: { text: 'Second & final.', type: 'text' },
        placement: 'virtual_tail',
        wrapper: { tag: 'note' },
      },
    ];

    const result = await new RuntimeAdditionalContextProvider({
      additionalContexts: fragments,
    }).process(createContext());

    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]).toEqual({ content: 'Hello', role: 'user' });
    expect(result.messages.at(-1)?.content).toBe(
      [
        '<context label="a&quot;&lt;&amp;&gt;">',
        '<data>',
        '{',
        '  "markup": "\\u003cvalue\\u003e"',
        '}',
        '</data>',
        '<tools>',
        '["read","write"]',
        '</tools>',
        '<instruction>Use &lt;data&gt; &amp; finish.</instruction>',
        '</context>',
        '',
        '<note>',
        'Second &amp; final.',
        '</note>',
      ].join('\n'),
    );
  });

  it('preserves fragment order and skips injection without fragments', async () => {
    const fragments: RuntimeAdditionalContextFragment[] = [
      {
        content: { text: 'tail-one', type: 'text' },
        placement: 'virtual_tail',
        wrapper: { tag: 'one' },
      },
      {
        content: { text: 'stable', type: 'text' },
        placement: 'stable_prefix',
        wrapper: { tag: 'stable' },
      },
      {
        content: { text: 'tail-two', type: 'text' },
        placement: 'virtual_tail',
        wrapper: { tag: 'two' },
      },
    ];

    const result = await new RuntimeAdditionalContextProvider({
      additionalContexts: fragments,
    }).process(createContext());
    const emptyResult = await new RuntimeAdditionalContextProvider({
      additionalContexts: [],
    }).process(createContext());
    const undefinedResult = await new RuntimeAdditionalContextProvider({}).process(createContext());

    expect(result.messages).toHaveLength(3);
    expect(result.messages[0]).toMatchObject({
      content: '<stable>\nstable\n</stable>',
      meta: { systemInjection: true },
      role: 'user',
    });
    expect(result.messages[1]).toEqual({ content: 'Hello', role: 'user' });
    expect(result.messages.at(-1)?.content).toBe(
      '<one>\ntail-one\n</one>\n\n<two>\ntail-two\n</two>',
    );
    expect(emptyResult.messages).toEqual(createContext().messages);
    expect(undefinedResult.messages).toEqual(createContext().messages);
  });

  it('reuses an existing synthetic tail user message', async () => {
    const result = await new RuntimeAdditionalContextProvider({
      additionalContexts: [
        {
          content: { text: 'Current stage.', type: 'text' },
          placement: 'virtual_tail',
          wrapper: { tag: 'stage_context' },
        },
      ],
    }).process({
      ...createContext(),
      messages: [
        { content: 'Hello', role: 'user' },
        {
          content: 'Existing hint',
          meta: { injectType: 'OtherProvider', virtualLastUser: true },
          role: 'user',
        },
      ],
    });

    expect(result.messages).toHaveLength(2);
    expect(result.messages.at(-1)?.content).toBe(
      'Existing hint\n\n<stage_context>\nCurrent stage.\n</stage_context>',
    );
  });

  it('prepends stable content to the shared system injection message', async () => {
    const result = await new RuntimeAdditionalContextProvider({
      additionalContexts: [
        {
          content: { text: 'Graph contract.', type: 'text' },
          placement: 'stable_prefix',
          wrapper: { tag: 'graph_node_context' },
        },
      ],
    }).process({
      ...createContext(),
      messages: [
        {
          content: 'Existing stable context',
          meta: { systemInjection: true },
          role: 'user',
        },
        { content: 'Hello', role: 'user' },
      ],
    });

    expect(result.messages).toHaveLength(2);
    expect(result.messages[0].content).toBe(
      '<graph_node_context>\nGraph contract.\n</graph_node_context>\n\nExisting stable context',
    );
  });

  it('renders tool-result fragments as one synthetic call batch after the tail text', async () => {
    const fragments: RuntimeAdditionalContextFragment[] = [
      {
        content: {
          sections: [{ format: 'compact_json', tag: 'boards', value: [{ id: 'b1' }] }],
          type: 'sections',
        },
        id: 'canvas',
        placement: 'virtual_tail',
        presentation: 'tool_result',
        wrapper: { tag: 'canvas_snapshot' },
      },
      {
        content: { text: 'Keep it short.', type: 'text' },
        placement: 'virtual_tail',
        wrapper: { tag: 'note' },
      },
      {
        content: { text: 'a < b', type: 'text' },
        placement: 'virtual_tail',
        presentation: 'tool_result',
        wrapper: { tag: 'selection state' },
      },
    ];

    const result = await new RuntimeAdditionalContextProvider({
      additionalContexts: fragments,
    }).process(createContext());

    expect(result.messages.map((message) => message.role)).toEqual([
      'user',
      'user',
      'assistant',
      'tool',
      'tool',
    ]);
    expect(result.messages[1].content).toBe('<note>\nKeep it short.\n</note>');
    expect(result.messages[2].tool_calls).toEqual([
      {
        function: { arguments: '{}', name: 'canvas_snapshot' },
        id: 'call_ctx_0_canvas_snapshot',
        type: 'function',
      },
      {
        function: { arguments: '{}', name: 'selection_state' },
        id: 'call_ctx_1_selection_state',
        type: 'function',
      },
    ]);
    expect(result.messages[3]).toMatchObject({
      content: '<canvas_snapshot>\n<boards>\n[{"id":"b1"}]\n</boards>\n</canvas_snapshot>',
      role: 'tool',
      tool_call_id: 'call_ctx_0_canvas_snapshot',
    });
    expect(result.messages[4]).toMatchObject({
      content: '<selection state>\na &lt; b\n</selection state>',
      tool_call_id: 'call_ctx_1_selection_state',
    });
  });

  it('keeps stable-prefix fragments as messages even when asked for a tool result', async () => {
    const result = await new RuntimeAdditionalContextProvider({
      additionalContexts: [
        {
          content: { text: 'Project rules.', type: 'text' },
          placement: 'stable_prefix',
          presentation: 'tool_result',
          wrapper: { tag: 'rules' },
        },
      ],
    }).process(createContext());

    expect(result.messages.map((message) => message.role)).toEqual(['user', 'user']);
    expect(result.messages[0].content).toBe('<rules>\nProject rules.\n</rules>');
  });
});
