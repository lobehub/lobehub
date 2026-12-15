import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { formatSelectedSkillsContext, formatSelectedToolsContext } from '../../providers';
import { MessagesEngine } from './MessagesEngine';
import type { MessagesEngineParams } from './types';

const variableGenerators = {
  date: () => '2026-01-01',
  email: () => 'owner@example.com',
  username: () => 'Owner',
};

const run = (messages: UIChatMessage[], options: Partial<MessagesEngineParams> = {}) =>
  new MessagesEngine({
    messages,
    model: 'gpt-4',
    provider: 'openai',
    variableGenerators,
    ...options,
  }).process();

const textOf = (content: unknown) =>
  typeof content === 'string' ? content : JSON.stringify(content);

describe('MessagesEngine — `{{...}}` written in the conversation', () => {
  it('fills the system prompt but sends user and assistant text as written', async () => {
    const result = await run(
      [
        { content: 'Template: <p>{{username}}</p>', id: 'u1', role: 'user' },
        {
          content: 'See [ref]: https://example.com/?e={{email}}',
          id: 'a1',
          role: 'assistant',
        },
        { content: 'And {{ email }} here', id: 'u2', role: 'user' },
      ] as UIChatMessage[],
      { systemRole: 'Hello {{username}}, today is {{date}}' },
    );

    const system = result.messages.find((message) => message.role === 'system');
    expect(system?.content).toContain('Hello Owner, today is 2026-01-01');

    const conversation = result.messages.filter((message) => message.role !== 'system');
    expect(conversation.map((message) => textOf(message.content))).toEqual([
      expect.stringContaining('Template: <p>{{username}}</p>'),
      'See [ref]: https://example.com/?e={{email}}',
      expect.stringContaining('And {{ email }} here'),
    ]);

    const payload = JSON.stringify(result.messages);
    expect(payload).not.toContain('');
    expect(payload.match(/owner@example\.com/g) ?? []).toHaveLength(0);
  });

  it('fills the input template around the user text, not inside it', async () => {
    const result = await run(
      [{ content: 'quote {{email}} verbatim', id: 'u1', role: 'user' }] as UIChatMessage[],
      { inputTemplate: '[{{date}}] {{text}}' },
    );

    const user = result.messages.find((message) => message.role === 'user');
    expect(textOf(user?.content)).toContain('[2026-01-01] quote {{email}} verbatim');
  });

  it('keeps multimodal text parts and nested group messages as written', async () => {
    const result = await run([
      {
        content: [{ text: 'part {{username}}', type: 'text' }],
        id: 'u1',
        role: 'user',
      },
      {
        children: [{ content: 'child {{email}}', id: 'c1' }],
        content: '',
        id: 'g1',
        role: 'assistantGroup',
      },
    ] as unknown as UIChatMessage[]);

    const payload = JSON.stringify(result.messages);
    expect(payload).toContain('part {{username}}');
    expect(payload).toContain('child {{email}}');
    expect(payload).not.toContain('');
    expect(payload).not.toContain('owner@example.com');
  });

  it('does not let a run of braces re-form a placeholder', async () => {
    const result = await run([
      { content: 'x {{{email}}} y {{{{username}}}}', id: 'u1', role: 'user' },
    ] as UIChatMessage[]);

    const user = result.messages.find((message) => message.role === 'user');
    expect(textOf(user?.content)).toContain('x {{{email}}} y {{{{username}}}}');
  });

  it('keeps private-use characters someone typed after `{` as written', async () => {
    const typed = 'a {{username}} b { c {{email}}';
    const result = await run([{ content: typed, id: 'u1', role: 'user' }] as UIChatMessage[], {
      systemRole: 'Keep { here, {{username}}',
    });

    const user = result.messages.find((message) => message.role === 'user');
    expect(textOf(user?.content)).toContain(typed);

    const system = result.messages.find((message) => message.role === 'system');
    expect(system?.content).toContain('Keep { here, Owner');

    expect(JSON.stringify(result.messages)).not.toContain('owner@example.com');
  });

  describe('selected skill / tool context persisted into the user message', () => {
    const selectionBlocks = [
      formatSelectedSkillsContext([
        { content: 'Run `lh agent run -a {{username}}`', identifier: 'lobehub', name: 'LobeHub' },
      ]),
      formatSelectedToolsContext([{ identifier: 'web-browsing', name: 'Web Browsing' }]),
    ].join('\n');
    const persisted = `quote {{email}} verbatim\n\n${selectionBlocks}`;
    const editorData = {
      root: {
        children: [
          {
            children: [
              {
                actionCategory: 'skill',
                actionType: 'lobehub',
                label: 'LobeHub',
                type: 'action-tag',
              },
              { text: ' quote {{email}} verbatim', type: 'text' },
            ],
            type: 'paragraph',
          },
        ],
        type: 'root',
      },
    };

    it('fills the persisted selection context but not the text typed around it', async () => {
      const result = await run([
        { content: persisted, editorData, id: 'u1', role: 'user' },
        { content: 'ok', id: 'a1', role: 'assistant' },
        { content: 'next', id: 'u2', role: 'user' },
      ] as unknown as UIChatMessage[]);

      const user = textOf(result.messages.find((message) => message.role === 'user')?.content);
      expect(user).toContain('Run `lh agent run -a Owner`');
      expect(user).toContain('quote {{email}} verbatim');
      expect(JSON.stringify(result.messages)).not.toContain('owner@example.com');
      expect(JSON.stringify(result.messages)).not.toContain('');
    });

    it('keeps the same block literal when the message records no selection', async () => {
      const result = await run([
        { content: persisted, id: 'u1', role: 'user' },
        { content: persisted, editorData, id: 'a1', role: 'assistant' },
      ] as unknown as UIChatMessage[]);

      const payload = JSON.stringify(result.messages);
      expect(payload).not.toContain('Owner');
      expect(payload).not.toContain('owner@example.com');
      expect(payload).toContain('lh agent run -a {{username}}');
    });
  });
});
