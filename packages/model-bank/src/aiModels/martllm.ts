import type { AIChatModelCard } from '../types/aiModel';

// A few models MartLLM lists, with the ids and limits its GET /v1/models
// returns (read 2026-12-26). The full list is fetched from the API. Prices are
// left out on purpose: each request costs what the provider that served it
// charged, so a fixed rate here would be wrong.
const martllmChatModels: AIChatModelCard[] = [
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_048_576,
    displayName: 'DeepSeek V4.1 Flash',
    enabled: true,
    id: 'deepseek/deepseek-v4.1-flash',
    maxOutput: 384_000,
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true, vision: true },
    contextWindowTokens: 1_048_576,
    displayName: 'Gemini 3.8 Flash',
    enabled: true,
    id: 'google/gemini-3.8-flash',
    maxOutput: 65_536,
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true },
    contextWindowTokens: 160_000,
    displayName: 'DeepSeek V3.2',
    enabled: true,
    id: 'deepseek/deepseek-v3.2',
    maxOutput: 32_768,
    type: 'chat',
  },
  {
    abilities: { functionCall: true, reasoning: true },
    contextWindowTokens: 198_000,
    displayName: 'GLM-4.6',
    id: 'z-ai/glm-4.6',
    maxOutput: 16_384,
    type: 'chat',
  },
];

export const allModels = [...martllmChatModels];

export default allModels;
