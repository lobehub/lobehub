import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import { SandboxChangesInjector } from '../SandboxChangesInjector';

const createContext = (messages: any[]): PipelineContext => ({
  initialState: { messages: [], model: 'test-model', provider: 'test-provider' },
  isAborted: false,
  messages,
  metadata: { maxTokens: 4000, model: 'test-model' },
});

const conversation = () => [
  { content: 'first', id: 'u1', role: 'user' },
  { content: 'reply', id: 'a1', role: 'assistant' },
  { content: 'second', id: 'u2', role: 'user' },
  { content: 'reply', id: 'a2', role: 'assistant' },
  { content: 'third', id: 'u3', role: 'user' },
];

describe('SandboxChangesInjector', () => {
  it('attaches each note to the user message it belongs to and leaves the others', async () => {
    const injector = new SandboxChangesInjector({
      changes: { u2: 'The sandbox workspace changed.' },
      enabled: true,
    });

    const result = await injector.process(createContext(conversation()));

    expect(result.messages[0].content).toBe('first');
    expect(result.messages[2].content).toContain('second');
    expect(result.messages[2].content).toContain('<sandbox_changes>');
    expect(result.messages[2].content).toContain('The sandbox workspace changed.');
    expect(result.messages[4].content).toBe('third');
  });

  it('renders a note identically on every request', async () => {
    const injector = new SandboxChangesInjector({ changes: { u2: 'note' }, enabled: true });

    const first = await injector.process(createContext(conversation()));
    const second = await injector.process(createContext(conversation()));

    expect(second.messages[2].content).toEqual(first.messages[2].content);
  });

  it('does nothing without notes', async () => {
    const injector = new SandboxChangesInjector({ enabled: false });

    const result = await injector.process(createContext(conversation()));

    expect(result.messages.map((m) => m.content)).toEqual(conversation().map((m) => m.content));
  });
});
