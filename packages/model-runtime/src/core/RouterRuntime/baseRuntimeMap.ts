import { LobeAniwaffleAI } from '../../providers/aniwaffle';
import { LobeAnthropicAI } from '../../providers/anthropic';
import { LobeAzureAI } from '../../providers/azureai';
import { LobeAzureOpenAI } from '../../providers/azureOpenai';
import { LobeBedrockAI } from '../../providers/bedrock';
import { LobeCloudflareAI } from '../../providers/cloudflare';
import { LobeDeepSeekAI } from '../../providers/deepseek';
import { LobeDoubaoSpeechAI } from '../../providers/doubaospeech';
import { LobeElevenLabsAI } from '../../providers/elevenlabs';
import { LobeFalAI } from '../../providers/fal';
import { LobeFishAudioAI } from '../../providers/fishaudio';
import { LobeGoogleAI } from '../../providers/google';
import { LobeMetaAI } from '../../providers/meta';
import { LobeMinimaxAI } from '../../providers/minimax';
import { LobeMoonshotAI } from '../../providers/moonshot';
import { LobeOpenAI } from '../../providers/openai';
import { LobeQwenAI } from '../../providers/qwen';
import { LobeTypeSafeAI } from '../../providers/typesafe';
import { LobeVertexAI } from '../../providers/vertexai';
import { LobeVolcengineAI } from '../../providers/volcengine';
import { LobeXAI } from '../../providers/xai';
import { LobeXiaomiMiMoAI } from '../../providers/xiaomimimo';
import { LobeZhipuAI } from '../../providers/zhipu';
import type { ApiType, RuntimeClass } from './apiTypes';

export const baseRuntimeMap = {
  aniwaffle: LobeAniwaffleAI,
  anthropic: LobeAnthropicAI,
  azure: LobeAzureAI,
  azureopenai: LobeAzureOpenAI,
  bedrock: LobeBedrockAI,
  cloudflare: LobeCloudflareAI,
  deepseek: LobeDeepSeekAI,
  doubaospeech: LobeDoubaoSpeechAI,
  elevenlabs: LobeElevenLabsAI,
  fal: LobeFalAI,
  fishaudio: LobeFishAudioAI,
  google: LobeGoogleAI,
  meta: LobeMetaAI,
  minimax: LobeMinimaxAI,
  moonshot: LobeMoonshotAI,
  openai: LobeOpenAI,
  qwen: LobeQwenAI,
  typesafe: LobeTypeSafeAI,
  vertexai: LobeVertexAI,
  volcengine: LobeVolcengineAI,
  xai: LobeXAI,
  xiaomimimo: LobeXiaomiMiMoAI,
  zhipu: LobeZhipuAI,
} satisfies Record<ApiType, RuntimeClass>;
