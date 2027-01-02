import { ENABLE_BUSINESS_FEATURES } from '@lobechat/business-const';

import type { ChatModelCard, ModelProviderCard } from '../types';
import Ai21Provider from './ai21';
import Ai302Provider from './ai302';
import Ai360Provider from './ai360';
import AiHubMixProvider from './aihubmix';
import AIStupidLevelProvider from './aistupidlevel';
import AkashChatProvider from './akashchat';
import AntGroupProvider from './antgroup';
import AnthropicProvider from './anthropic';
import AzureProvider from './azure';
import AzureAIProvider from './azureai';
import BaichuanProvider from './baichuan';
import BailianCodingPlanProvider from './bailianCodingPlan';
import BedrockProvider from './bedrock';
import BflProvider from './bfl';
import CerebrasProvider from './cerebras';
import ChatGPTProvider from './chatGPT';
import CloudflareProvider from './cloudflare';
import CohereProvider from './cohere';
import CometAPIProvider from './cometapi';
import ComfyUIProvider from './comfyui';
import DeepSeekProvider from './deepseek';
import DoubaoSpeechProvider from './doubaospeech';
import ElevenLabsProvider from './elevenlabs';
import FalProvider from './fal';
import FireworksAIProvider from './fireworksai';
import FishAudioProvider from './fishaudio';
import GiteeAIProvider from './giteeai';
import GithubProvider from './github';
import GithubCopilotProvider from './githubCopilot';
import GLMCodingPlanProvider from './glmCodingPlan';
import GoogleProvider from './google';
import GroqProvider from './groq';
import HigressProvider from './higress';
import HuggingFaceProvider from './huggingface';
import HunyuanProvider from './hunyuan';
import InfiniAIProvider from './infiniai';
import InternLMProvider from './internlm';
import JinaProvider from './jina';
import KimiCodingPlanProvider from './kimiCodingPlan';
import LMStudioProvider from './lmstudio';
import LobeBaseProvider from './lobebase';
import LobeHubProvider from './lobehub';
import LongCatProvider from './longcat';
import MagpieProvider from './magpie';
import MetaProvider from './meta';
import MinimaxProvider from './minimax';
import MinimaxCodingPlanProvider from './minimaxCodingPlan';
import MistralProvider from './mistral';
import ModelScopeProvider from './modelscope';
import MoonshotProvider from './moonshot';
import NebiusProvider from './nebius';
import NewAPIProvider from './newapi';
import NovitaProvider from './novita';
import NvidiaProvider from './nvidia';
import OllamaProvider from './ollama';
import OllamaCloudProvider from './ollamacloud';
import OpenAIProvider from './openai';
import OpenCodeCodingPlanProvider from './opencodeCodingPlan';
import OpenCodeZenProvider from './opencodeZen';
import OpenRouterProvider from './openrouter';
import PerplexityProvider from './perplexity';
import PPIOProvider from './ppio';
import QiniuProvider from './qiniu';
import QwenProvider from './qwen';
import ReplicateProvider from './replicate';
import SambaNovaProvider from './sambanova';
import Search1APIProvider from './search1api';
import SenseNovaProvider from './sensenova';
import SiliconCloudProvider from './siliconcloud';
import SparkProvider from './spark';
import StepfunProvider from './stepfun';
import StraicoProvider from './straico';
import StreamLakeProvider from './streamlake';
import SuperGrokProvider from './superGrok';
import TaichuProvider from './taichu';
import TencentcloudProvider from './tencentcloud';
import TogetherAIProvider from './togetherai';
import { TypeSafeProvider } from './typesafe';
import UnslothProvider from './unsloth';
import UpstageProvider from './upstage';
import V0Provider from './v0';
import VercelAIGatewayProvider from './vercelaigateway';
import VertexAIProvider from './vertexai';
import VLLMProvider from './vllm';
import VolcengineProvider from './volcengine';
import VolcengineCodingPlanProvider from './volcengineCodingPlan';
import WenxinProvider from './wenxin';
import XAIProvider from './xai';
import XiaomiMiMoProvider from './xiaomimimo';
import XinferenceProvider from './xinference';
import ZenMuxProvider from './zenmux';
import ZeroOneProvider from './zeroone';
import ZhiPuProvider from './zhipu';

/**
 * @deprecated
 */
export const LOBE_DEFAULT_MODEL_LIST: ChatModelCard[] = [
  OpenAIProvider.chatModels,
  QwenProvider.chatModels,
  ZhiPuProvider.chatModels,
  BedrockProvider.chatModels,
  DeepSeekProvider.chatModels,
  GoogleProvider.chatModels,
  GroqProvider.chatModels,
  GithubProvider.chatModels,
  MinimaxProvider.chatModels,
  MistralProvider.chatModels,
  ModelScopeProvider.chatModels,
  MoonshotProvider.chatModels,
  OllamaProvider.chatModels,
  VLLMProvider.chatModels,
  XinferenceProvider.chatModels,
  OpenRouterProvider.chatModels,
  TogetherAIProvider.chatModels,
  FireworksAIProvider.chatModels,
  PerplexityProvider.chatModels,
  AnthropicProvider.chatModels,
  HuggingFaceProvider.chatModels,
  XAIProvider.chatModels,
  JinaProvider.chatModels,
  SambaNovaProvider.chatModels,
  CohereProvider.chatModels,
  V0Provider.chatModels,
  ZeroOneProvider.chatModels,
  StepfunProvider.chatModels,
  NovitaProvider.chatModels,
  NvidiaProvider.chatModels,
  BaichuanProvider.chatModels,
  TaichuProvider.chatModels,
  CloudflareProvider.chatModels,
  Ai360Provider.chatModels,
  AiHubMixProvider.chatModels,
  AIStupidLevelProvider.chatModels,
  SiliconCloudProvider.chatModels,
  GiteeAIProvider.chatModels,
  UpstageProvider.chatModels,
  SparkProvider.chatModels,
  Ai21Provider.chatModels,
  HunyuanProvider.chatModels,
  WenxinProvider.chatModels,
  SenseNovaProvider.chatModels,
  InternLMProvider.chatModels,
  HigressProvider.chatModels,
  PPIOProvider.chatModels,
  Search1APIProvider.chatModels,
  InfiniAIProvider.chatModels,
  QiniuProvider.chatModels,
  VercelAIGatewayProvider.chatModels,
].flat();

const SHARED_MODEL_PROVIDER_LIST: ModelProviderCard[] = [
  AnthropicProvider,
  GoogleProvider,
  GLMCodingPlanProvider,
  KimiCodingPlanProvider,
  OpenAIProvider,
  ChatGPTProvider,
  DeepSeekProvider,
  XinferenceProvider,
  MoonshotProvider,
  BedrockProvider,
  BailianCodingPlanProvider,
  VertexAIProvider,
  { ...AzureProvider, chatModels: [] },
  AzureAIProvider,
  MetaProvider,
  XAIProvider,
  QwenProvider,
  ZhiPuProvider,
  MinimaxProvider,
  MistralProvider,
  XiaomiMiMoProvider,
  AiHubMixProvider,
  AIStupidLevelProvider,
  OpenRouterProvider,
  FalProvider,
  ElevenLabsProvider,
  FishAudioProvider,
  DoubaoSpeechProvider,
  OllamaProvider,
  OllamaCloudProvider,
  VLLMProvider,
  UnslothProvider,
  ComfyUIProvider,
  HuggingFaceProvider,
  CloudflareProvider,
  GithubProvider,
  GithubCopilotProvider,
  NewAPIProvider,
  BflProvider,
  NovitaProvider,
  PPIOProvider,
  Ai302Provider,
  NvidiaProvider,
  TogetherAIProvider,
  TypeSafeProvider,
  FireworksAIProvider,
  GroqProvider,
  PerplexityProvider,
  ModelScopeProvider,
  Ai21Provider,
  UpstageProvider,
  SuperGrokProvider,
  JinaProvider,
  SambaNovaProvider,
  CohereProvider,
  V0Provider,
  WenxinProvider,
  TencentcloudProvider,
  HunyuanProvider,
  SiliconCloudProvider,
  ZeroOneProvider,
  SparkProvider,
  SenseNovaProvider,
  StepfunProvider,
  BaichuanProvider,
  VolcengineProvider,
  VolcengineCodingPlanProvider,
  MinimaxCodingPlanProvider,
  LMStudioProvider,
  InternLMProvider,
  HigressProvider,
  GiteeAIProvider,
  TaichuProvider,
  Ai360Provider,
  Search1APIProvider,
  InfiniAIProvider,
  AkashChatProvider,
  QiniuProvider,
  ReplicateProvider,
  NebiusProvider,
  CometAPIProvider,
  VercelAIGatewayProvider,
  CerebrasProvider,
  ZenMuxProvider,
  OpenCodeZenProvider,
  OpenCodeCodingPlanProvider,
  StraicoProvider,
  LongCatProvider,
  MagpieProvider,
  StreamLakeProvider,
  AntGroupProvider,
];

// Business builds serve hosted models through LobeHub; LobeBase is for self-hosted deployments.
const BUSINESS_MODEL_PROVIDER_LIST = [LobeHubProvider, ...SHARED_MODEL_PROVIDER_LIST];
const SELF_HOSTED_MODEL_PROVIDER_LIST = [LobeBaseProvider, ...SHARED_MODEL_PROVIDER_LIST];

/**
 * Built-in providers in display order.
 *
 * A function rather than a module-level list because `ENABLE_BUSINESS_FEATURES`
 * can change after this module loads: the desktop renderer starts in business
 * mode and switches off once the server it connects to reports a self-hosted
 * deployment. Each mode keeps one stable array, so callers may compare or
 * memoize the result.
 */
export const getDefaultModelProviderList = (): ModelProviderCard[] =>
  ENABLE_BUSINESS_FEATURES ? BUSINESS_MODEL_PROVIDER_LIST : SELF_HOSTED_MODEL_PROVIDER_LIST;

export const filterEnabledModels = (provider: ModelProviderCard) => {
  return provider.chatModels.filter((v) => v.enabled).map((m) => m.id);
};

const getProviderSettings = (id: string) =>
  getDefaultModelProviderList().find((provider) => provider.id === id)?.settings;

/** See `AiProviderSettings.acceptDeploymentName`. */
export const isProviderAcceptDeploymentName = (id: string) =>
  !!getProviderSettings(id)?.acceptDeploymentName;

/**
 * Whether the provider picks Responses or Chat Completions per model while its switch is
 * untouched. See `AiProviderSettings.responsesApiModels`.
 */
export const isProviderResponsesApiPerModel = (id: string) =>
  !!getProviderSettings(id)?.responsesApiModels?.length;

export const isProviderDisableBrowserRequest = (id: string) => {
  const provider = getDefaultModelProviderList().find(
    (v) => v.id === id && (v.disableBrowserRequest || v.settings?.disableBrowserRequest),
  );
  return !!provider;
};

/**
 * Providers that run on the user's own machine: requests leave from the device
 * unless `fetchOnClient` says otherwise (a desktop app or a deployment that
 * proxies them sets it to `false`).
 *
 * magpie belongs here for the same reason: the user runs it, and it answers on
 * `127.0.0.1`. A deployment that reaches one elsewhere sets `MAGPIE_PROXY_URL`,
 * which arrives as `fetchOnClient: false` and keeps the requests on the server.
 */
const LOCAL_FETCH_ON_CLIENT_PROVIDERS = new Set(['lmstudio', 'magpie', 'ollama', 'unsloth']);

/** A provider the user or the deployment runs. It takes no key, only an address. */
export const isLocalProvider = (provider: string) => LOCAL_FETCH_ON_CLIENT_PROVIDERS.has(provider);

export interface ProviderFetchOnClientConfig {
  /** The user's choice, else the deployment's override for the provider. */
  fetchOnClient?: boolean;
  keyVaults?: { apiKey?: string; baseURL?: string };
}

/**
 * Whether requests to `provider` must leave from the user's device rather than
 * the server — the single rule the client and the server both apply, so the
 * server never relays a call the client did not prepare for (or the reverse).
 *
 * 1. A provider that disables browser requests always runs on the server.
 * 2. Local providers (magpie / Ollama / LM Studio / Unsloth) follow `fetchOnClient`, default the device.
 * 3. Neither a base URL nor an API key: the server's own configuration.
 * 4. Only a base URL: an endpoint the server may not reach, so the device.
 * 5. Otherwise `fetchOnClient`, default the server.
 */
export const isProviderFetchOnClient = (
  provider: string,
  config: ProviderFetchOnClientConfig | undefined,
): boolean => {
  if (isProviderDisableBrowserRequest(provider)) return false;

  if (isLocalProvider(provider)) return config?.fetchOnClient ?? true;

  const hasEndpoint = !!config?.keyVaults?.baseURL;
  const hasApiKey = !!config?.keyVaults?.apiKey;
  if (!hasEndpoint && !hasApiKey) return false;
  if (hasEndpoint && !hasApiKey) return true;

  return config?.fetchOnClient ?? false;
};

/**
 * Human-readable provider name for a provider id (`meta` → `Meta`). Unknown ids
 * (custom providers, typos) fall back to the id itself so callers always get a
 * non-empty label.
 */
export const getProviderDisplayName = (id: string) =>
  getDefaultModelProviderList().find((provider) => provider.id === id)?.name || id;

export const isProviderOAuthDeviceFlow = (id?: string) =>
  getDefaultModelProviderList().some(
    (provider) => provider.id === id && provider.settings?.authType === 'oauthDeviceFlow',
  );

export { default as Ai21ProviderCard } from './ai21';
export { default as Ai302ProviderCard } from './ai302';
export { default as Ai360ProviderCard } from './ai360';
export { default as AiHubMixProviderCard } from './aihubmix';
export { default as AIStupidLevelProviderCard } from './aistupidlevel';
export { default as AkashChatProviderCard } from './akashchat';
export { default as AntGroupProviderCard } from './antgroup';
export { default as AnthropicProviderCard } from './anthropic';
export { default as AzureProviderCard } from './azure';
export { default as AzureAIProviderCard } from './azureai';
export { default as BaichuanProviderCard } from './baichuan';
export { default as BailianCodingPlanProviderCard } from './bailianCodingPlan';
export { default as BedrockProviderCard } from './bedrock';
export { default as BflProviderCard } from './bfl';
export { default as CerebrasProviderCard } from './cerebras';
export { default as ChatGPTProviderCard } from './chatGPT';
export { default as CloudflareProviderCard } from './cloudflare';
export { default as CohereProviderCard } from './cohere';
export { default as CometAPIProviderCard } from './cometapi';
export { default as ComfyUIProviderCard } from './comfyui';
export { default as DeepSeekProviderCard } from './deepseek';
export { default as DoubaoSpeechProviderCard } from './doubaospeech';
export { default as ElevenLabsProviderCard } from './elevenlabs';
export { default as FalProviderCard } from './fal';
export { default as FireworksAIProviderCard } from './fireworksai';
export { default as FishAudioProviderCard } from './fishaudio';
export { default as GiteeAIProviderCard } from './giteeai';
export { default as GithubProviderCard } from './github';
export { default as GithubCopilotProviderCard } from './githubCopilot';
export { default as GLMCodingPlanProviderCard } from './glmCodingPlan';
export { default as GoogleProviderCard } from './google';
export { default as GroqProviderCard } from './groq';
export { default as HigressProviderCard } from './higress';
export { default as HuggingFaceProviderCard } from './huggingface';
export { default as HunyuanProviderCard } from './hunyuan';
export { default as InfiniAIProviderCard } from './infiniai';
export { default as InternLMProviderCard } from './internlm';
export { default as JinaProviderCard } from './jina';
export { default as KimiCodingPlanProviderCard } from './kimiCodingPlan';
export { default as LMStudioProviderCard } from './lmstudio';
export { default as LobeBaseProviderCard } from './lobebase';
export { default as LobeHubProviderCard } from './lobehub';
export { default as LongCatProviderCard } from './longcat';
export { default as MagpieProviderCard } from './magpie';
export { default as MetaProviderCard } from './meta';
export { default as MinimaxProviderCard } from './minimax';
export { default as MinimaxCodingPlanProviderCard } from './minimaxCodingPlan';
export { default as MistralProviderCard } from './mistral';
export { default as ModelScopeProviderCard } from './modelscope';
export { default as MoonshotProviderCard } from './moonshot';
export { default as NebiusProviderCard } from './nebius';
export { default as NewAPIProviderCard } from './newapi';
export { default as NovitaProviderCard } from './novita';
export { default as NvidiaProviderCard } from './nvidia';
export { default as OllamaProviderCard } from './ollama';
export { default as OllamaCloudProviderCard } from './ollamacloud';
export { default as OpenAIProviderCard } from './openai';
export { default as OpenCodeCodingPlanProviderCard } from './opencodeCodingPlan';
export { default as OpenCodeZenProviderCard } from './opencodeZen';
export { default as OpenRouterProviderCard } from './openrouter';
export { default as PerplexityProviderCard } from './perplexity';
export { default as PPIOProviderCard } from './ppio';
export { default as QiniuProviderCard } from './qiniu';
export { default as QwenProviderCard } from './qwen';
export { default as ReplicateProviderCard } from './replicate';
export { default as SambaNovaProviderCard } from './sambanova';
export { default as Search1APIProviderCard } from './search1api';
export { default as SenseNovaProviderCard } from './sensenova';
export { default as SiliconCloudProviderCard } from './siliconcloud';
export { default as SparkProviderCard } from './spark';
export { default as StepfunProviderCard } from './stepfun';
export { default as StraicoProviderCard } from './straico';
export { default as StreamLakeProviderCard } from './streamlake';
export { default as SuperGrokProviderCard } from './superGrok';
export { default as TaichuProviderCard } from './taichu';
export { default as TencentCloudProviderCard } from './tencentcloud';
export { default as TogetherAIProviderCard } from './togetherai';
export { default as UnslothProviderCard } from './unsloth';
export { default as UpstageProviderCard } from './upstage';
export { default as V0ProviderCard } from './v0';
export { default as VercelAIGatewayProviderCard } from './vercelaigateway';
export { default as VertexAIProviderCard } from './vertexai';
export { default as VLLMProviderCard } from './vllm';
export { default as VolcengineProviderCard } from './volcengine';
export { default as VolcengineCodingPlanProviderCard } from './volcengineCodingPlan';
export { default as WenxinProviderCard } from './wenxin';
export { default as XAIProviderCard } from './xai';
export { default as XiaomiMiMoProviderCard } from './xiaomimimo';
export { default as XinferenceProviderCard } from './xinference';
export { default as ZenMuxProviderCard } from './zenmux';
export { default as ZeroOneProviderCard } from './zeroone';
export { default as ZhiPuProviderCard } from './zhipu';
