import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import { DisabledToolCallFilter } from '../DisabledToolCallFilter';
import { ToolMessageReorder } from '../ToolMessageReorder';

const createContext = (messages: any[]): PipelineContext => ({
  initialState: { messages: [], model: 'test-model', provider: 'test-provider' },
  isAborted: false,
  messages,
  metadata: {},
});

const toolCall = (id: string, name: string) => ({
  function: { arguments: '{}', name },
  id,
  type: 'function' as const,
});

describe('DisabledToolCallFilter', () => {
  it('is a no-op and records no metadata when no tool is disabled', async () => {
    const messages = [
      { content: 'hi', id: 'u1', role: 'user' },
      { content: '', id: 'a1', role: 'assistant', tool_calls: [toolCall('c1', 'search____query')] },
    ];

    for (const config of [{}, { disabledToolIdentifiers: [] }]) {
      const result = await new DisabledToolCallFilter(config).process(createContext(messages));

      expect(result.messages).toEqual(messages);
      expect(result.metadata.disabledToolCallFilter).toBeUndefined();
    }
  });

  it('removes tool calls whose name equals the disabled identifier', async () => {
    const result = await new DisabledToolCallFilter({
      disabledToolIdentifiers: ['search'],
    }).process(
      createContext([
        {
          content: 'Let me look',
          id: 'a1',
          role: 'assistant',
          tool_calls: [toolCall('c1', 'search')],
        },
      ]),
    );

    expect(result.messages[0]).toEqual({ content: 'Let me look', id: 'a1', role: 'assistant' });
    expect(result.messages[0]).not.toHaveProperty('tool_calls');
  });

  it('removes tool calls with the "____" separator prefix but not a mere string prefix', async () => {
    const result = await new DisabledToolCallFilter({
      disabledToolIdentifiers: ['search'],
    }).process(
      createContext([
        {
          content: '',
          id: 'a1',
          role: 'assistant',
          tool_calls: [
            toolCall('c1', 'search____query'),
            toolCall('c2', 'search_extra'),
            toolCall('c3', 'searchable____query'),
            toolCall('c4', 'my-search'),
          ],
        },
      ]),
    );

    expect((result.messages[0] as any).tool_calls.map((c: any) => c.id)).toEqual([
      'c2',
      'c3',
      'c4',
    ]);
    expect(result.metadata.disabledToolCallFilter).toEqual({
      filteredAssistantMessages: 1,
      filteredToolCalls: 1,
    });
  });

  it('removes tool calls matched through the message tools entries by id', async () => {
    const result = await new DisabledToolCallFilter({
      disabledToolIdentifiers: ['search'],
    }).process(
      createContext([
        {
          content: '',
          id: 'a1',
          role: 'assistant',
          // The function name is an opaque hashed name; only `tools` links it to the plugin.
          tool_calls: [toolCall('c1', 'hashed_name'), toolCall('c2', 'other____run')],
          tools: [
            { apiName: 'query', arguments: '{}', id: 'c1', identifier: 'search', type: 'default' },
            { apiName: 'run', arguments: '{}', id: 'c2', identifier: 'other', type: 'default' },
          ],
        },
      ]),
    );

    const message = result.messages[0] as any;
    expect(message.tool_calls.map((c: any) => c.id)).toEqual(['c2']);
    expect(message.tools.map((t: any) => t.id)).toEqual(['c2']);
    expect(result.metadata.disabledToolCallFilter).toEqual({
      filteredAssistantMessages: 1,
      filteredToolCalls: 1,
    });
  });

  it('drops tool_calls and tools keys entirely when every call is disabled, keeping content', async () => {
    const result = await new DisabledToolCallFilter({
      disabledToolIdentifiers: ['search', 'crawl'],
    }).process(
      createContext([
        {
          content: 'Searching',
          id: 'a1',
          role: 'assistant',
          tool_calls: [toolCall('c1', 'search____query'), toolCall('c2', 'crawl____page')],
          tools: [
            { apiName: 'query', arguments: '{}', id: 'c1', identifier: 'search', type: 'default' },
            { apiName: 'page', arguments: '{}', id: 'c2', identifier: 'crawl', type: 'default' },
          ],
        },
      ]),
    );

    expect(result.messages[0]).toEqual({ content: 'Searching', id: 'a1', role: 'assistant' });
    expect(result.metadata.disabledToolCallFilter).toEqual({
      filteredAssistantMessages: 1,
      filteredToolCalls: 2,
    });
  });

  it('keeps an assistant message with only disabled calls and empty content (calls stripped)', async () => {
    const result = await new DisabledToolCallFilter({
      disabledToolIdentifiers: ['search'],
    }).process(
      createContext([
        { content: '', id: 'a1', role: 'assistant', tool_calls: [toolCall('c1', 'search____q')] },
      ]),
    );

    // The processor does not delete messages; it only strips the calls.
    expect(result.messages).toEqual([{ content: '', id: 'a1', role: 'assistant' }]);
  });

  it('counts filtered assistant messages and tool calls across the history and leaves others untouched', async () => {
    const untouchedAssistant = {
      content: '',
      id: 'a3',
      role: 'assistant',
      tool_calls: [toolCall('c4', 'other____run')],
    };
    const user = { content: 'hi', id: 'u1', role: 'user' };

    const result = await new DisabledToolCallFilter({
      disabledToolIdentifiers: ['search'],
    }).process(
      createContext([
        user,
        {
          content: '',
          id: 'a1',
          role: 'assistant',
          tool_calls: [toolCall('c1', 'search____a'), toolCall('c2', 'search____b')],
        },
        {
          content: '',
          id: 'a2',
          role: 'assistant',
          tool_calls: [toolCall('c3', 'search____c'), toolCall('c5', 'other____run')],
        },
        untouchedAssistant,
      ]),
    );

    expect(result.metadata.disabledToolCallFilter).toEqual({
      filteredAssistantMessages: 2,
      filteredToolCalls: 3,
    });
    expect(result.messages[0]).toBe(user);
    expect(result.messages[3]).toBe(untouchedAssistant);
    expect((result.messages[2] as any).tool_calls.map((c: any) => c.id)).toEqual(['c5']);
  });

  it('does not mutate the input messages', async () => {
    const original = {
      content: '',
      id: 'a1',
      role: 'assistant',
      tool_calls: [toolCall('c1', 'search____q')],
    };
    const context = createContext([original]);

    await new DisabledToolCallFilter({ disabledToolIdentifiers: ['search'] }).process(context);

    expect(original.tool_calls).toHaveLength(1);
    expect(context.messages[0]).toBe(original);
  });

  it('leaves the now-orphaned tool messages for ToolMessageReorder to drop', async () => {
    const context = createContext([
      { content: 'q', id: 'u1', role: 'user' },
      {
        content: '',
        id: 'a1',
        role: 'assistant',
        tool_calls: [toolCall('c1', 'search____q'), toolCall('c2', 'other____run')],
      },
      { content: 'result', id: 't1', role: 'tool', tool_call_id: 'c1' },
      { content: 'ok', id: 't2', role: 'tool', tool_call_id: 'c2' },
    ]);

    const filtered = await new DisabledToolCallFilter({
      disabledToolIdentifiers: ['search'],
    }).process(context);

    // The filter itself keeps the tool message of the removed call...
    expect(filtered.messages.map((m) => m.id)).toEqual(['u1', 'a1', 't1', 't2']);

    // ...and ToolMessageReorder drops it so no orphan tool result is sent.
    const reordered = await new ToolMessageReorder().process(filtered);
    expect(reordered.messages.map((m) => m.id)).toEqual(['u1', 'a1', 't2']);
  });
});
