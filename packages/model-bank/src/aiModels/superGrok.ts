import type { AIChatModelCard } from '../types/aiModel';

// Grok models available through the SuperGrok / X Premium subscription.
// Same model ids as the `xai` provider, but without pricing: usage is
// covered by the flat-rate subscription, so per-token cost would mislead.
// Recent generations are listed by default — older models can still
// be pulled in via the remote model list.
// ref: https://docs.x.ai/docs/models
const superGrokChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      search: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 500_000,
    description:
      "SpaceXAI's flagship model for long-running coding, agentic tasks, and knowledge work — configurable reasoning (low/medium/high/xhigh).",
    displayName: 'Grok 4.7',
    enabled: true,
    family: 'grok',
    generation: 'grok-4.7',
    id: 'grok-4.7',
    knowledgeCutoff: '2026-05',
    releasedAt: '2026-09-21',
    settings: {
      extendParams: ['preserveThinking'],
      reasoningEffort: { default: 'high', levels: ['low', 'medium', 'high', 'xhigh'] },
      searchImpl: 'params',
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      search: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 500_000,
    description:
      "SpaceXAI's flagship model for coding, agentic tasks, and knowledge work — configurable reasoning (low/medium/high/xhigh).",
    displayName: 'Grok 4.6',
    enabled: true,
    family: 'grok',
    generation: 'grok-4.6',
    id: 'grok-4.6',
    knowledgeCutoff: '2026-02',
    releasedAt: '2026-08-12',
    settings: {
      extendParams: ['preserveThinking'],
      reasoningEffort: { default: 'high', levels: ['low', 'medium', 'high', 'xhigh'] },
      searchImpl: 'params',
    },
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      search: true,
      structuredOutput: true,
      vision: true,
    },
    contextWindowTokens: 500_000,
    description:
      "SpaceXAI's flagship model for coding, agentic tasks, and knowledge work — configurable reasoning (low/medium/high, always on).",
    displayName: 'Grok 4.5',
    enabled: true,
    family: 'grok',
    generation: 'grok-4.5',
    id: 'grok-4.5',
    releasedAt: '2026-07-08',
    settings: {
      extendParams: ['preserveThinking'],
      reasoningEffort: { levels: ['low', 'medium', 'high'] },
      searchImpl: 'params',
    },
    type: 'chat',
  },
];

export default superGrokChatModels;
