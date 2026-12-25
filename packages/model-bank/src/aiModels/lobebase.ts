import type { AiFullModelCard } from '../types/aiModel';
import anthropic from './anthropic';
import deepseek from './deepseek';
import google from './google';
import minimax from './minimax';
import moonshot from './moonshot';
import openai from './openai';
import qwen from './qwen';
import xai from './xai';
import xiaomimimo from './xiaomimimo';
import zhipu from './zhipu';

/**
 * Models LobeBase sells, by the official provider whose card describes them.
 *
 * LobeBase serves each model through its vendor's own API and bills the
 * vendor's list price, so the vendor's card (abilities, limits, pricing, extend
 * params) applies unchanged. The LobeBase runtime routes each model to the same
 * vendor's runtime, which keeps those params meaningful.
 *
 * Source: https://lobebase.com/prices (accessed 2026-12-01), matched against
 * `GET /v1/models` the same day. Models added later
 * still reach users through the model fetcher (`GET /v1/models`).
 */
export const LOBEBASE_MODELS: [source: AiFullModelCard[], ids: string[]][] = [
  [
    anthropic,
    [
      'claude-opus-5-6',
      'claude-sonnet-5-6',
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-2',
      'claude-fable-5-1',
      'claude-opus-5',
      'claude-sonnet-5',
      'claude-haiku-4-5-20251001',
    ],
  ],
  [
    openai,
    [
      'gpt-6.2-sol',
      'gpt-6.2-astra',
      'gpt-6.1-sol',
      'gpt-6-sol',
      'gpt-6-astra',
      'gpt-6-luna',
      'gpt-5.6-sol',
      'gpt-5.6-terra',
      'gpt-5.6-luna',
      'gpt-image-2.6-flare',
      'gpt-image-2.5-flare',
      'gpt-image-2.5-sunburst',
      'gpt-image-2',
    ],
  ],
  [
    google,
    [
      'gemini-4-argon',
      'gemini-4-carbon',
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.1-pro-preview',
      'gemini-nano-banana-3',
      'gemini-nano-banana-2.1',
      'gemini-3.1-flash-image',
      'gemini-3.1-flash-lite-image',
      'gemini-3-pro-image-preview',
    ],
  ],
  [xai, ['grok-4.7', 'grok-4.6']],
  [zhipu, ['glm-5.3', 'glm-5.3-flash', 'glm-5.2']],
  [moonshot, ['kimi-k3.1-pro', 'kimi-k3', 'kimi-k2.7-code']],
  [deepseek, ['deepseek-flash']],
  [qwen, ['qwen3.8-max', 'qwen3.8-max-0902']],
  [xiaomimimo, ['mimo-v2.6-pro', 'mimo-v2.6-flash']],
  [minimax, ['MiniMax-M3.1-Flash']],
];

/** A vendor's card without `isOfficial`: LobeBase resells the model, it does not make it. */
const pick = (source: AiFullModelCard[], ids: string[]): AiFullModelCard[] =>
  ids.flatMap((id) => {
    const card = source.find((model) => model.id === id);
    if (!card) return [];

    const { isOfficial: _isOfficial, ...resold } = card;
    return [resold as AiFullModelCard];
  });

export const allModels: AiFullModelCard[] = LOBEBASE_MODELS.flatMap(([source, ids]) =>
  pick(source, ids),
);

export default allModels;
