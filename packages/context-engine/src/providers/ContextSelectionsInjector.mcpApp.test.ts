import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../types';
import { ContextSelectionsInjector } from './ContextSelectionsInjector';

describe('MCP App context', () => {
  it('injects app context beside the other selections, naming its app', async () => {
    const context: PipelineContext = {
      initialState: { messages: [], model: 'test', provider: 'test' },
      isAborted: false,
      messages: [
        {
          content: 'Question',
          role: 'user',
          metadata: {
            contextSelections: [
              {
                content: 'app-selection',
                id: 'a',
                identifier: 'notes',
                source: 'mcpApp',
                title: 'Notes',
              },
              { content: 'normal-selection', id: 'b', source: 'text' },
            ],
          },
        },
      ],
      metadata: { maxTokens: 4000, model: 'test' },
    };
    const result = await new ContextSelectionsInjector({ enabled: true }).process(context);
    expect(result.messages[0].content).toContain('normal-selection');
    expect(result.messages[0].content).toContain('app-selection');
    expect(result.messages[0].content).toContain('identifier="notes"');
  });
});
