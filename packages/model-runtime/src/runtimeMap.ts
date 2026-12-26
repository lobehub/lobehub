import { LobeAi21AI } from './providers/ai21';
import { Lobe302AI } from './providers/ai302';
import { LobeAi360AI } from './providers/ai360';
import { LobeAiHubMixAI } from './providers/aihubmix';
import { LobeAkashChatAI } from './providers/akashchat';
import { LobeAntGroupAI } from './providers/antgroup';
import { LobeAnthropicAI } from './providers/anthropic';
import { LobeAzureAI } from './providers/azureai';
import { LobeAzureOpenAI } from './providers/azureOpenai';
import { LobeBaichuanAI } from './providers/baichuan';
import { LobeBailianCodingPlanAI } from './providers/bailianCodingPlan';
import { LobeBedrockAI } from './providers/bedrock';
import { LobeBflAI } from './providers/bfl';
import { LobeCerebrasAI } from './providers/cerebras';
import { LobeChatGPTAI } from './providers/chatGPT';
import { LobeCloudflareAI } from './providers/cloudflare';
import { LobeCohereAI } from './providers/cohere';
import { LobeCometAPIAI } from './providers/cometapi';
import { LobeComfyUI } from './providers/comfyui';
import { LobeDeepSeekAI } from './providers/deepseek';
import { LobeDoubaoSpeechAI } from './providers/doubaospeech';
import { LobeElevenLabsAI } from './providers/elevenlabs';
import { LobeFalAI } from './providers/fal';
import { LobeFireworksAI } from './providers/fireworksai';
import { LobeFishAudioAI } from './providers/fishaudio';
import { LobeGiteeAI } from './providers/giteeai';
import { LobeGithubAI } from './providers/github';
import { LobeGithubCopilotAI } from './providers/githubCopilot';
import { LobeGLMCodingPlanAI } from './providers/glmCodingPlan';
import { LobeGoogleAI } from './providers/google';
import { LobeGroq } from './providers/groq';
import { LobeHigressAI } from './providers/higress';
import { LobeHuggingFaceAI } from './providers/huggingface';
import { LobeHunyuanAI } from './providers/hunyuan';
import { LobeInfiniAI } from './providers/infiniai';
import { LobeInternLMAI } from './providers/internlm';
import { LobeJinaAI } from './providers/jina';
import { LobeKimiCodingPlanAI } from './providers/kimiCodingPlan';
import { LobeLMStudioAI } from './providers/lmstudio';
import { LobeLobeBaseAI } from './providers/lobebase';
import { LobeHubAI } from './providers/lobehub';
import { LobeLongCatAI } from './providers/longcat';
import { LobeMagpieAI } from './providers/magpie';
import { LobeMetaAI } from './providers/meta';
import { LobeMinimaxAI } from './providers/minimax';
import { LobeMinimaxCodingPlanAI } from './providers/minimaxCodingPlan';
import { LobeMistralAI } from './providers/mistral';
import { LobeModelScopeAI } from './providers/modelscope';
import { LobeMoonshotAI } from './providers/moonshot';
import { LobeNebiusAI } from './providers/nebius';
import { LobeNewAPIAI } from './providers/newapi';
import { LobeNovitaAI } from './providers/novita';
import { LobeNvidiaAI } from './providers/nvidia';
import { LobeOllamaAI } from './providers/ollama';
import { LobeOllamaCloudAI } from './providers/ollamacloud';
import { LobeOpenAI } from './providers/openai';
import { LobeOpenCodeCodingPlanAI } from './providers/opencodeCodingPlan';
import { LobeOpenCodeZenAI } from './providers/opencodeZen';
import { LobeOpenRouterAI } from './providers/openrouter';
import { LobePerplexityAI } from './providers/perplexity';
import { LobePPIOAI } from './providers/ppio';
import { LobeQiniuAI } from './providers/qiniu';
import { LobeQwenAI } from './providers/qwen';
import { LobeReplicateAI } from './providers/replicate';
import { LobeSambaNovaAI } from './providers/sambanova';
import { LobeSearch1API } from './providers/search1api';
import { LobeSenseNovaAI } from './providers/sensenova';
import { LobeSiliconCloudAI } from './providers/siliconcloud';
import { LobeSparkAI } from './providers/spark';
import { LobeStandardComputeAI } from './providers/standardcompute';
import { LobeStepfunAI } from './providers/stepfun';
import { LobeStraicoAI } from './providers/straico';
import { LobeStreamLakeAI } from './providers/streamlake';
import { LobeSuperGrokAI } from './providers/superGrok';
import { LobeTaichuAI } from './providers/taichu';
import { LobeTencentCloudAI } from './providers/tencentcloud';
import { LobeTogetherAI } from './providers/togetherai';
import { LobeTypeSafeAI } from './providers/typesafe';
import { LobeUnslothAI } from './providers/unsloth';
import { LobeUpstageAI } from './providers/upstage';
import { LobeV0AI } from './providers/v0';
import { LobeVercelAIGatewayAI } from './providers/vercelaigateway';
import { LobeVLLMAI } from './providers/vllm';
import { LobeVolcengineAI } from './providers/volcengine';
import { LobeVolcengineCodingPlanAI } from './providers/volcengineCodingPlan';
import { LobeWenxinAI } from './providers/wenxin';
import { LobeXAI } from './providers/xai';
import { LobeXiaomiMiMoAI } from './providers/xiaomimimo';
import { LobeXinferenceAI } from './providers/xinference';
import { LobeZenMuxAI } from './providers/zenmux';
import { LobeZeroOneAI } from './providers/zeroone';
import { LobeZhipuAI } from './providers/zhipu';

export const providerRuntimeMap = {
  ai21: LobeAi21AI,
  ai302: Lobe302AI,
  ai360: LobeAi360AI,
  aihubmix: LobeAiHubMixAI,
  akashchat: LobeAkashChatAI,
  antgroup: LobeAntGroupAI,
  anthropic: LobeAnthropicAI,
  bailiancodingplan: LobeBailianCodingPlanAI,
  azure: LobeAzureOpenAI,
  azureai: LobeAzureAI,
  baichuan: LobeBaichuanAI,
  bedrock: LobeBedrockAI,
  bfl: LobeBflAI,
  cerebras: LobeCerebrasAI,
  chatgpt: LobeChatGPTAI,
  cloudflare: LobeCloudflareAI,
  cohere: LobeCohereAI,
  cometapi: LobeCometAPIAI,
  comfyui: LobeComfyUI,
  deepseek: LobeDeepSeekAI,
  doubaospeech: LobeDoubaoSpeechAI,
  elevenlabs: LobeElevenLabsAI,
  fal: LobeFalAI,
  fireworksai: LobeFireworksAI,
  fishaudio: LobeFishAudioAI,
  giteeai: LobeGiteeAI,
  github: LobeGithubAI,
  githubcopilot: LobeGithubCopilotAI,
  google: LobeGoogleAI,
  glmcodingplan: LobeGLMCodingPlanAI,
  groq: LobeGroq,
  higress: LobeHigressAI,
  huggingface: LobeHuggingFaceAI,
  hunyuan: LobeHunyuanAI,
  infiniai: LobeInfiniAI,
  internlm: LobeInternLMAI,
  jina: LobeJinaAI,
  kimicodingplan: LobeKimiCodingPlanAI,
  lmstudio: LobeLMStudioAI,
  lobebase: LobeLobeBaseAI,
  lobehub: LobeHubAI,
  longcat: LobeLongCatAI,
  magpie: LobeMagpieAI,
  meta: LobeMetaAI,
  minimax: LobeMinimaxAI,
  minimaxcodingplan: LobeMinimaxCodingPlanAI,
  mistral: LobeMistralAI,
  modelscope: LobeModelScopeAI,
  moonshot: LobeMoonshotAI,
  nebius: LobeNebiusAI,
  newapi: LobeNewAPIAI,
  novita: LobeNovitaAI,
  nvidia: LobeNvidiaAI,
  ollama: LobeOllamaAI,
  ollamacloud: LobeOllamaCloudAI,
  opencodecodingplan: LobeOpenCodeCodingPlanAI,
  opencodezen: LobeOpenCodeZenAI,
  openai: LobeOpenAI,
  openrouter: LobeOpenRouterAI,
  perplexity: LobePerplexityAI,
  ppio: LobePPIOAI,
  qiniu: LobeQiniuAI,
  qwen: LobeQwenAI,
  replicate: LobeReplicateAI,
  router: LobeNewAPIAI,
  sambanova: LobeSambaNovaAI,
  search1api: LobeSearch1API,
  sensenova: LobeSenseNovaAI,
  siliconcloud: LobeSiliconCloudAI,
  spark: LobeSparkAI,
  standardcompute: LobeStandardComputeAI,
  stepfun: LobeStepfunAI,
  straico: LobeStraicoAI,
  streamlake: LobeStreamLakeAI,
  supergrok: LobeSuperGrokAI,
  taichu: LobeTaichuAI,
  tencentcloud: LobeTencentCloudAI,
  togetherai: LobeTogetherAI,
  typesafe: LobeTypeSafeAI,
  unsloth: LobeUnslothAI,
  upstage: LobeUpstageAI,
  v0: LobeV0AI,
  vercelaigateway: LobeVercelAIGatewayAI,
  vllm: LobeVLLMAI,
  volcengine: LobeVolcengineAI,
  volcenginecodingplan: LobeVolcengineCodingPlanAI,
  wenxin: LobeWenxinAI,
  xai: LobeXAI,
  xiaomimimo: LobeXiaomiMiMoAI,
  xinference: LobeXinferenceAI,
  zenmux: LobeZenMuxAI,
  zeroone: LobeZeroOneAI,
  zhipu: LobeZhipuAI,
};
