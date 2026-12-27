import * as mecha from '@lobechat/mecha';
import type { UIChatMessage } from '@lobechat/types';
import { afterEach, expect, it, vi } from 'vitest';

import { DEFAULT_AGENT_CONFIG } from '@/const/settings';
import { useAiInfraStore } from '@/store/aiInfra';
import { getToolStoreState } from '@/store/tool';

import { chatService } from './index';
import * as factProviders from './mecha/contextFactProviders';

const initial = useAiInfraStore.getState();

afterEach(() => {
  vi.restoreAllMocks();
  useAiInfraStore.setState(initial);
});

const model = 'claude-opus-4-6';
const provider = 'anthropic';

const build = async (ttl: '5m' | '1h' | undefined, disabled = false) => {
  vi.spyOn(factProviders, 'createBrowserContextFactProviders').mockReturnValue({});
  vi.spyOn(getToolStoreState(), 'ensureAgentSkillsLoaded').mockResolvedValue(undefined);
  const run = vi.spyOn(mecha, 'runContextEngineering');
  useAiInfraStore.setState({
    enabledAiModels: [
      {
        abilities: {},
        id: model,
        providerId: provider,
        settings: { contextCachingTTL: ttl, extendParams: ['disableContextCaching'] },
        type: 'chat',
      },
    ],
    ensureModelReasoningConfig: vi.fn(),
  });

  const prepared = await chatService.buildAssistantMessageContext({
    messages: [],
    model,
    provider,
    resolvedAgentConfig: {
      agentConfig: { ...DEFAULT_AGENT_CONFIG, model, provider },
      chatConfig: { disableContextCaching: disabled },
      isBuiltinAgent: false,
      plugins: [],
    },
  });

  const [snapshot] = run.mock.calls[0]!;
  return { params: prepared.params, snapshot };
};

it.each([
  ['1h', false],
  ['5m', false],
  ['1h', true],
  [undefined, false],
] as const)('keeps cache %s on the payload with caching disabled=%s', async (ttl, disabled) => {
  const { params, snapshot } = await build(ttl, disabled);
  expect(params.contextCachingTTL).toBe(disabled ? undefined : ttl);
  if (disabled) expect(params).toMatchObject({ enabledContextCaching: false });
  expect(mecha.buildMessagesEngineParams(snapshot).promptCacheDuration).toBe(false);
});

it.each([
  ['1h', 2, 120_000],
  [undefined, 15, 300_000],
] as const)(
  'replays the same client trim for %s after a warm server request',
  async (ttl, gap, chars) => {
    const { snapshot } = await build(ttl);
    const start = 1_700_000_000_000;
    const now = start + gap * 60_000;
    // Near the 5m/1h rewrite threshold for explicit mode and above it for Auto.
    const messages = [
      ...['readFile', 'writeFile'].map((apiName) => ({
        content: apiName === 'readFile' ? 'x'.repeat(120_000) : 'Written',
        id: apiName,
        plugin: { apiName, arguments: '{"path":"/a.ts"}', identifier: 'lobe-local-system' },
        pluginState: { path: '/a.ts' },
        role: 'tool',
      })),
      ...Array.from({ length: 21 }, (_, i) => ({ content: 'Pad', id: `a${i}`, role: 'assistant' })),
      {
        content: 'z'.repeat(chars),
        createdAt: start,
        id: 'cached',
        metadata: { promptCache: { requestStartedAt: start, ttlSeconds: 3600 } },
        model,
        provider,
        role: 'assistant',
      },
      { content: 'Next', createdAt: now, id: 'next', role: 'user' },
    ] as UIChatMessage[];
    const trim = (rows: UIChatMessage[]) =>
      mecha.runContextEngineering({ ...snapshot, run: { ...snapshot.run, messages: rows } });
    const current = await trim(messages);
    const reply = {
      content: 'Reply',
      createdAt: now,
      id: 'reply',
      model,
      provider,
      role: 'assistant',
    };
    const later = { content: 'Later', createdAt: now + 4_000_000, id: 'later', role: 'user' };
    const replay = await trim([...messages, reply, later] as UIChatMessage[]);
    const trimmed = current.metadata.staleToolResultTrim?.trimmedMessages;
    expect(replay.metadata.staleToolResultTrim?.carriedMessages).toBe(trimmed);
    expect(trimmed).toBe(1);

    // A server reply at this same boundary has facts the client can replay.
    const promptCache = {
      explicitOneHour: ttl === '1h',
      requestStartedAt: now,
      ttlSeconds: ttl === '1h' ? 3600 : 300,
    };
    const recorded = await trim([
      ...messages,
      { ...reply, metadata: { promptCache } },
      later,
    ] as UIChatMessage[]);
    expect(recorded.metadata.staleToolResultTrim?.carriedMessages).toBe(0);
  },
);
