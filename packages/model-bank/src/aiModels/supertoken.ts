import type { AIChatModelCard } from '../types/aiModel';

// https://supertoken.id/models/
// https://supertoken.id/models.json
const supertokenChatModels: AIChatModelCard[] = [
  {
    abilities: {
      functionCall: true,
    },
    description:
      'Automatic model router on SuperToken that picks an active model for general chat and coding tasks.',
    displayName: 'SuperToken Auto',
    enabled: true,
    id: 'supertoken/auto',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'DeepSeek V4.1 Flash (1214) served via SuperToken with a 1M context window and up to 384K output tokens.',
    displayName: 'DeepSeek V4.1 Flash 1214',
    enabled: true,
    family: 'deepseek',
    generation: 'deepseek-v4.1',
    id: 'supertoken/deepseek-v4.1-flash-1214',
    maxOutput: 384_000,
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    contextWindowTokens: 1_000_000,
    description:
      'DeepSeek V4.1 Flash (1017) served via SuperToken with a 1M context window and up to 384K output tokens.',
    displayName: 'DeepSeek V4.1 Flash 1017',
    family: 'deepseek',
    generation: 'deepseek-v4.1',
    id: 'supertoken/deepseek-v4.1-flash-1017',
    maxOutput: 384_000,
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    description: 'Anthropic Claude Fable 5.2 served via SuperToken.',
    displayName: 'Claude Fable 5.2',
    enabled: true,
    family: 'claude',
    id: 'supertoken/claude-fable-5-2',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    description: 'Anthropic Claude Haiku 5.5 served via SuperToken.',
    displayName: 'Claude Haiku 5.5',
    enabled: true,
    family: 'claude',
    id: 'supertoken/claude-haiku-5-5',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    description: 'OpenAI GPT 6 Luna served via SuperToken.',
    displayName: 'GPT 6 Luna',
    enabled: true,
    family: 'gpt',
    id: 'supertoken/gpt-6-luna',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    description: 'OpenAI GPT 6 Tera served via SuperToken.',
    displayName: 'GPT 6 Tera',
    family: 'gpt',
    id: 'supertoken/gpt-6-tera',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    description: 'Z.ai GLM 5.3 Flash served via SuperToken.',
    displayName: 'GLM 5.3 Flash',
    enabled: true,
    family: 'glm',
    id: 'supertoken/glm-5.3-flash',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    description: 'Qwen 4 Pro Max served via SuperToken.',
    displayName: 'Qwen 4 Pro Max',
    enabled: true,
    family: 'qwen',
    id: 'supertoken/qwen4-pro-max',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
    },
    description: 'Upstage Solar Mini 4.5 served via SuperToken.',
    displayName: 'Solar Mini 4.5',
    family: 'solar',
    id: 'supertoken/solar-mini-4-5',
    type: 'chat',
  },
];

export const allModels = [...supertokenChatModels];

export default allModels;
