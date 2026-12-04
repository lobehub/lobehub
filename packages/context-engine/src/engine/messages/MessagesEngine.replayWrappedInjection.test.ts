import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { MessagesEngine } from './MessagesEngine';
import type { MessagesEngineParams } from './types';

const reply = {
  content: 'Mention the 128G mac here',
  id: 'u1',
  metadata: {
    contextSelections: [
      {
        content: 'Asked yesterday whether it took off',
        id: 'sel',
        messageId: 'a0',
        senderName: 'Writer',
        source: 'message',
      },
    ],
  },
  role: 'user',
} as UIChatMessage;

const process = (
  invocationId: string,
  messages: UIChatMessage[],
  overrides: Partial<MessagesEngineParams> = {},
) =>
  new MessagesEngine({
    contextReplay: { invocationId },
    enableSystemDate: false,
    initialContext: { projectContext: { contextPrompt: 'Project: Launch' } },
    messages,
    model: 'gpt-4',
    provider: 'openai',
    systemRole: 'persona',
    ...overrides,
  }).process();

describe('context replay with a quoted reply', () => {
  it('captures project context when the reply already carries a system context block', async () => {
    const result = await process('a1', [reply]);
    const wire = JSON.stringify(result.messages);

    expect(wire).toContain('Asked yesterday whether it took off');
    expect(wire).toContain('<project_context>\\nProject: Launch\\n</project_context>');
    expect(result.metadata.contextReplaySnapshot?.changes.map((c) => c.key)).toContain(
      'ProjectContextInjector',
    );
  });

  it('records the same project context whether or not the turn quotes a message', async () => {
    const quoted = await process('a1', [reply]);
    const previous = {
      content: 'answer',
      id: 'a1',
      metadata: { contextReplay: quoted.metadata.contextReplaySnapshot },
      role: 'assistant',
    } as UIChatMessage;
    const plain = await process('a2', [
      reply,
      previous,
      { content: 'Next', id: 'u2', role: 'user' } as UIChatMessage,
    ]);

    // Unchanged project context must not be re-emitted just because the quote went away.
    expect(plain.metadata.contextReplaySnapshot?.changes.map((c) => c.key)).not.toContain(
      'ProjectContextInjector',
    );
  });
});
