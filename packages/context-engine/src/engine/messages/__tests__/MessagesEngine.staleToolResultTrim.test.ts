import { describe, expect, it } from 'vitest';

import type { UIChatMessage } from '@/types/index';

import { MessagesEngine } from '../MessagesEngine';
import type { MessagesEngineParams } from '../types';

/**
 * The `enableStaleToolResultTrim` engine param gates the
 * StaleToolResultTrimProcessor: undefined / true trims (default), explicit
 * false leaves the history untouched.
 */

const READ_CONTENT = 'x'.repeat(120_000);

const assistantWithToolCall = (id: string, apiName: string, args: Record<string, unknown>) =>
  ({
    content: '',
    id,
    role: 'assistant',
    tools: [
      {
        apiName,
        arguments: JSON.stringify(args),
        id: `call-${apiName}`,
        identifier: 'lobe-local-system',
        type: 'builtin',
      },
    ],
  }) as unknown as UIChatMessage;

const toolMessage = (
  apiName: string,
  content: string,
  pluginState: Record<string, unknown>,
  args: Record<string, unknown>,
): UIChatMessage =>
  ({
    content,
    id: `tool-${apiName}`,
    plugin: {
      apiName,
      arguments: JSON.stringify(args),
      identifier: 'lobe-local-system',
    },
    pluginState,
    role: 'tool',
    tool_call_id: `call-${apiName}`,
  }) as unknown as UIChatMessage;

// A readFile result superseded by a later write to the same path, pushed out
// of the default 20-message recency window and past the default 100k minimum
// tool-char gate so the trim fires by default.
const supersededReadMessages = (): UIChatMessage[] => [
  assistantWithToolCall('a1', 'readFile', { path: '/a.ts' }),
  toolMessage('readFile', READ_CONTENT, { loc: [0, 200], path: '/a.ts' }, { path: '/a.ts' }),
  assistantWithToolCall('a2', 'writeFile', { path: '/a.ts' }),
  toolMessage(
    'writeFile',
    'Successfully wrote to /a.ts',
    { path: '/a.ts', success: true },
    { path: '/a.ts' },
  ),
  ...Array.from(
    { length: 21 },
    (_, i) =>
      ({ content: `recent ${i}`, id: `pad-${i}`, role: 'assistant' }) as unknown as UIChatMessage,
  ),
];

const createParams = (overrides?: Partial<MessagesEngineParams>): MessagesEngineParams => ({
  capabilities: { isCanUseFC: () => true },
  messages: [],
  model: 'gpt-4',
  provider: 'openai',
  systemRole: 'You are a helpful assistant',
  ...overrides,
});

const payloadText = (messages: any[]) =>
  messages
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    .join('\n');

describe('MessagesEngine — stale tool result trimming switch', () => {
  it('trims a superseded readFile result by default (param undefined)', async () => {
    const engine = new MessagesEngine(createParams({ messages: supersededReadMessages() }));

    const result = await engine.process();

    const payload = payloadText(result.messages);
    expect(payload).not.toContain(READ_CONTENT);
    expect(payload).toContain('superseded by a later write');
  });

  it.each([
    ['claude-sonnet-5-5', undefined, undefined, 15, true],
    ['claude-haiku-5-5', undefined, undefined, 15, false],
    ['claude-sonnet-5-5', false, undefined, 15, false],
    ['claude-sonnet-5-5', '5m', 1, 15, false],
    ['claude-sonnet-5-5', '5m', 14 * 60_000, 16, true],
    ['claude-sonnet-5-5', '5m', 14 * 60_000, 20, false],
  ] as const)(
    'respects the last request on %s (cache %s, empty step at %sms, user at %im)',
    async (model, promptCacheDuration, empty, minute, warm) => {
      const start = 1_700_000_000_000;
      const provider = 'anthropic';
      const messages = [
        ...supersededReadMessages(),
        {
          children: [
            { content: 'First step', id: 'first' },
            {
              content: 'z'.repeat(300_000),
              createdAt: start,
              id: 'last',
              metadata: { promptCache: { requestStartedAt: start, ttlSeconds: 3600 } },
              model: 'claude-sonnet-5-5',
              provider,
            },
            ...(empty
              ? [
                  {
                    content: '',
                    createdAt: start + empty,
                    id: 'empty',
                    metadata: { promptCache: { requestStartedAt: start + empty, ttlSeconds: 300 } },
                    model,
                    provider,
                  },
                ]
              : []),
            { content: '', council: [{ id: 'a' }, { id: 'b' }], id: 'display-only' },
          ],
          content: '',
          createdAt: start - 1000,
          id: 'group',
          model: 'claude-haiku-5-5',
          provider,
          role: 'supervisor',
        },
        { content: 'Continue', createdAt: start + minute * 60_000, id: 'next', role: 'user' },
      ] as UIChatMessage[];
      const result = await new MessagesEngine(
        createParams({ messages, model, promptCacheDuration, provider }),
      ).process();

      expect(payloadText(result.messages).includes(READ_CONTENT)).toBe(warm);
    },
  );

  it.each([
    ['taskCallback', '  '],
    ['verify', ''],
    ['verify', 'Retry the failed check'],
    ['taskCallback', 'Task complete'],
  ] as const)('keeps a warm read across %s with content %j', async (role, content) => {
    const model = 'claude-sonnet-5-5';
    const provider = 'anthropic';
    const start = 1_700_000_000_000;
    const messages = [
      ...supersededReadMessages(),
      {
        content: 'z'.repeat(300_000),
        createdAt: start,
        id: 'cached',
        metadata: { promptCache: { requestStartedAt: start, ttlSeconds: 3600 } },
        model,
        provider,
        role: 'assistant',
      },
      { content, createdAt: start + 900_000, id: 'card', role },
      ...(!content.trim()
        ? [{ content: 'Continue', createdAt: start + 901_000, id: 'next', role: 'user' }]
        : []),
    ] as UIChatMessage[];

    const result = await new MessagesEngine(
      createParams({
        agentDocumentChanges: { card: [{ id: 'doc', kind: 'edited', title: 'Release guide' }] },
        messages,
        model,
        provider,
        sandboxChanges: { card: 'Workspace moved' },
        skillChanges: { card: [{ identifier: 'lookup', kind: 'added', name: 'Asset lookup' }] },
      }),
    ).process();

    expect(payloadText(result.messages).includes(READ_CONTENT)).toBe(true);
    const userText = payloadText(result.messages.filter((message) => message.role === 'user'));
    expect(userText).toContain(content.trim() || 'Continue');
    for (const note of ['Release guide', 'Workspace moved', 'Asset lookup']) {
      expect(userText.includes(note), note).toBe(!!content.trim());
    }
  });

  it('leaves the history untouched when enableStaleToolResultTrim is false', async () => {
    const engine = new MessagesEngine(
      createParams({ enableStaleToolResultTrim: false, messages: supersededReadMessages() }),
    );

    const result = await engine.process();

    const payload = payloadText(result.messages);
    expect(payload).toContain(READ_CONTENT);
    expect(payload).not.toContain('superseded by a later write');
  });
});
