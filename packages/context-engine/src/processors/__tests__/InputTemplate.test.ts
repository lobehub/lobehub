import { describe, expect, it } from 'vitest';

import { createContext } from '../../testUtils';
import { InputTemplateProcessor } from '../InputTemplate';

describe('InputTemplateProcessor', () => {
  it('should apply template to user messages', async () => {
    const processor = new InputTemplateProcessor({
      inputTemplate: 'Template: {{text}} - End',
    });

    const context = createContext([
      {
        id: '1',
        role: 'user',
        content: 'Original user message',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        id: '2',
        role: 'assistant',
        content: 'Assistant response',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);

    const result = await processor.process(context);

    expect(result.messages[0].content).toBe('Template: Original user message - End');
    expect(result.messages[1].content).toBe('Assistant response'); // Assistant message unchanged
    expect(result.metadata.inputTemplateProcessed).toBe(1);
  });

  it('should skip processing when no template is configured', async () => {
    const processor = new InputTemplateProcessor({});

    const context = createContext([
      {
        id: '1',
        role: 'user',
        content: 'User message',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);

    const result = await processor.process(context);

    expect(result.messages[0].content).toBe('User message'); // Unchanged
    expect(result.metadata.inputTemplateProcessed).toBeUndefined();
  });

  it('should handle template without {{text}} placeholder', async () => {
    const processor = new InputTemplateProcessor({
      inputTemplate: 'Static template content',
    });

    const context = createContext([
      {
        id: '1',
        role: 'user',
        content: 'Original message',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);

    const result = await processor.process(context);

    expect(result.messages[0].content).toBe('Static template content');
    expect(result.metadata.inputTemplateProcessed).toBe(1);
  });

  it('emits template expressions literally instead of evaluating them', async () => {
    // Nothing is compiled or evaluated any more, so a buffered-code block is
    // plain text — the previous behaviour (swallow the error, keep the
    // original message) has no failure mode left to exercise.
    const processor = new InputTemplateProcessor({
      inputTemplate: '<%- invalid javascript code %> {{text}}',
    });

    const context = createContext([
      {
        content: 'User message',
        createdAt: Date.now(),
        id: '1',
        role: 'user',
        updatedAt: Date.now(),
      },
    ]);

    const result = await processor.process(context);

    expect(result.messages[0].content).toBe('<%- invalid javascript code %> User message');
    expect(result.metadata.inputTemplateProcessed).toBe(1);
  });

  it('should only process user messages, not assistant messages', async () => {
    const processor = new InputTemplateProcessor({
      inputTemplate: 'Processed: {{text}}',
    });

    const context = createContext([
      {
        id: '1',
        role: 'user',
        content: 'User message',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        id: '2',
        role: 'assistant',
        content: 'Assistant message',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        id: '3',
        role: 'system',
        content: 'System message',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);

    const result = await processor.process(context);

    expect(result.messages[0].content).toBe('Processed: User message');
    expect(result.messages[1].content).toBe('Assistant message'); // Unchanged
    expect(result.messages[2].content).toBe('System message'); // Unchanged
    expect(result.metadata.inputTemplateProcessed).toBe(1);
  });

  // A background sub-agent's report arrives as a user message from that
  // sub-agent; the template is for what the human typed.
  it('leaves a sub-agent result message untouched', async () => {
    const processor = new InputTemplateProcessor({ inputTemplate: 'Template: {{text}} - End' });

    const result = await processor.process({
      initialState: { messages: [], model: 'gpt-4', provider: 'openai', systemRole: '', tools: [] },
      isAborted: false,
      messages: [
        {
          content: 'The poem',
          createdAt: Date.now(),
          id: '1',
          metadata: { subAgentCallback: { name: 'Poet', status: 'completed', threadId: 'thd' } },
          role: 'user',
          updatedAt: Date.now(),
        },
      ],
      metadata: { maxTokens: 4096, model: 'gpt-4' },
    } as any);

    expect(result.messages[0].content).toBe('The poem');
  });

  it('substitutes {{text}} without evaluating template expressions', async () => {
    // The template is user-authored and, on the server path, runs where
    // credentials live — `<% %>` must stay literal text.
    const processor = new InputTemplateProcessor({
      inputTemplate: 'PREPROCESSED: {{text}} <% if (1) { %>oops<% } %> <%- process.env.SECRET %>',
    });

    const result = await processor.process(
      createContext([
        {
          content: 'hello',
          createdAt: Date.now(),
          id: '1',
          role: 'user',
          updatedAt: Date.now(),
        },
      ]),
    );

    expect(result.messages[0].content).toBe(
      'PREPROCESSED: hello <% if (1) { %>oops<% } %> <%- process.env.SECRET %>',
    );
  });

  it('keeps $ replacement patterns in the user text literal', async () => {
    const processor = new InputTemplateProcessor({ inputTemplate: 'Q: {{text}}' });

    const result = await processor.process(
      createContext([
        {
          content: 'cost is $& and $1',
          createdAt: Date.now(),
          id: '1',
          role: 'user',
          updatedAt: Date.now(),
        },
      ]),
    );

    expect(result.messages[0].content).toBe('Q: cost is $& and $1');
  });
});
