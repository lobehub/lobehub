import { isInlineVisualsModel } from '@lobechat/prompts';
import anthropicModels from 'model-bank/anthropic';
import deepseekModels from 'model-bank/deepseek';
import googleModels from 'model-bank/google';
import openaiModels from 'model-bank/openai';
import zhipuModels from 'model-bank/zhipu';
import { describe, expect, it } from 'vitest';

const evaluated = [
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-sonnet-5',
  'claude-haiku-4-5-20251001',
  'gpt-6.2-sol',
  'gpt-6-astra',
  'gpt-6-luna',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gemini-3.8-flash',
  'glm-5.3-flash',
  'deepseek-flash',
];

describe('inline visuals model list', () => {
  it('opens the guide for the evaluated models, each a chat model of its vendor', () => {
    const chatIds = new Set(
      [...anthropicModels, ...deepseekModels, ...googleModels, ...openaiModels, ...zhipuModels]
        .filter((card) => card.type === 'chat')
        .map((card) => card.id),
    );

    expect(evaluated.filter((id) => !isInlineVisualsModel(id))).toEqual([]);
    expect(evaluated.filter((id) => !chatIds.has(id))).toEqual([]);
  });

  it('keeps the guide closed for models that failed the evaluation', () => {
    const rejected = [
      'gemini-3.5-flash',
      'gpt-5.4-nano',
      'gpt-5.4-mini',
      'gpt-4.1-mini',
      'gpt-6.2-astra',
      'claude-haiku-5-5',
      'claude-fable-5-2',
    ];

    expect(rejected.filter((id) => isInlineVisualsModel(id))).toEqual([]);
  });
});
