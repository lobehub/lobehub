import { DEFAULT_MINI_PROVIDER } from '@lobechat/business-const';
import { DEFAULT_MINI_MODEL, DEFAULT_USER_MEMORY_EMBEDDING_MODEL_ITEM } from '@lobechat/const';

import { knowledgeEnv } from '@/envs/knowledge';
import {
  type GlobalMemoryExtractionConfig,
  type GlobalMemoryLayer,
  type MemoryAgentPublicConfig,
  type MemoryLayerExtractorPublicConfig,
} from '@/types/serverConfig';

import { parseFilesConfig } from './parseFilesConfig';

const MEMORY_LAYERS: GlobalMemoryLayer[] = [
  'activity',
  'context',
  'experience',
  'identity',
  'preference',
];

const DEFAULT_WORKFLOW_PROCESS_USER_TOPICS_PARALLELISM = 25;

// NOTICE: Hard per-user, per-run fan-out ceiling. A single user with a large backlog of
// un-extracted topics must never enqueue an unbounded flood of process-topic runs (we have seen a
// single user back up 650k+ QStash messages). flowControl only caps concurrency, not queue depth,
// so this count cap is the actual backlog guard. Remaining topics stay "un-extracted" and are
// picked up by later hourly runs, so the cap self-drains without dropping data.
const DEFAULT_WORKFLOW_MAX_TOPICS_PER_USER_PER_RUN = 100;

const parseTokenLimitEnv = (value?: string) => {
  if (value === undefined) return undefined;
  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;

  return Math.floor(parsed);
};

const parsePositiveIntegerEnv = (value: string | undefined, fallback: number) => {
  if (value === undefined) return fallback;
  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;

  return parsed;
};

// NOTICE:
// Memory context limit envs reserve only the dynamic context slice that we trim before requests.
// The final provider request still adds system prompts, user prompt wrappers, JSON schemas, tools,
// and response tokens. Configure layer/persona limits to 65%-75% of the provider context window,
// not the hard model maximum. For example, a 272000-token provider limit should use roughly
// 176800-204000 here so wrappers cannot push the final request over the limit.
// TODO: Move these provider-window assumptions to model-bank once it exposes context-window and
// embedding-input-limit capability metadata for each model.

export type MemoryAgentConfig = MemoryAgentPublicConfig & {
  apiKey?: string;
  language?: string;
  model: string;
};

export type MemoryLayerExtractorConfig = MemoryLayerExtractorPublicConfig &
  MemoryAgentConfig & {
    layers: Record<GlobalMemoryLayer, string>;
  };

export interface MemoryExtractionPrivateConfig {
  agentBenchmarkLoCoMo: MemoryAgentConfig;
  /** Memory consolidation (contexts / dossiers); falls back to the persona writer. */
  agentConsolidation: MemoryAgentConfig;
  agentGateKeeper: MemoryAgentConfig;
  agentGateKeeperPreferredModels?: string[];
  agentGateKeeperPreferredProviders?: string[];
  agentLayerExtractor: MemoryLayerExtractorConfig;
  agentLayerExtractorPreferredModels?: string[];
  agentLayerExtractorPreferredProviders?: string[];
  agentPersonaWriter: MemoryAgentConfig;
  agentPersonaWriterPreferredModels?: string[];
  agentPersonaWriterPreferredProviders?: string[];
  concurrency?: number;
  /**
   * UTC hour at which the hourly run also starts the incremental consolidation of every
   * consolidated user; undefined disables it.
   */
  consolidationNightlyHourUtc?: number;
  embedding: MemoryAgentConfig;
  embeddingPreferredModels?: string[];
  embeddingPreferredProviders?: string[];
  featureFlags: {
    enableBenchmarkLoCoMo: boolean;
  };
  observabilityS3?: {
    accessKeyId?: string;
    bucketName?: string;
    enabled: boolean;
    endpoint?: string;
    forcePathStyle?: boolean;
    pathPrefix?: string;
    region?: string;
    secretAccessKey?: string;
  };
  upstashWorkflowExtraHeaders?: Record<string, string>;
  webhook: {
    baseUrl?: string;
    headers?: Record<string, string>;
  };
  whitelistUsers?: string[];
  workflow?: {
    /** Hard cap on topics fanned out per user per run; guards against QStash backlog storms. */
    maxTopicsPerUserPerRun: number;
    /** Maximum active process-user-topics workflow workers across all users. */
    processUserTopicsParallelism: number;
  };
}

const parseGateKeeperAgent = (): MemoryAgentConfig => {
  const apiKey = process.env.MEMORY_USER_MEMORY_GATEKEEPER_API_KEY;
  const baseURL = process.env.MEMORY_USER_MEMORY_GATEKEEPER_BASE_URL;
  const model = process.env.MEMORY_USER_MEMORY_GATEKEEPER_MODEL || DEFAULT_MINI_MODEL;
  const provider = process.env.MEMORY_USER_MEMORY_GATEKEEPER_PROVIDER || DEFAULT_MINI_PROVIDER;
  const language = process.env.MEMORY_USER_MEMORY_GATEKEEPER_LANGUAGE || 'English';

  return {
    apiKey,
    baseURL,
    language,
    model,
    provider,
  };
};

const parseBenchmarkLoCoMoAgent = (fallback: MemoryAgentConfig): MemoryAgentConfig => {
  const model = process.env.MEMORY_USER_MEMORY_BENCHMARK_LOCOMO_AGENT_MODEL || fallback.model;
  const provider =
    process.env.MEMORY_USER_MEMORY_BENCHMARK_LOCOMO_AGENT_PROVIDER ||
    fallback.provider ||
    DEFAULT_MINI_PROVIDER;

  return {
    apiKey: process.env.MEMORY_USER_MEMORY_BENCHMARK_LOCOMO_AGENT_API_KEY ?? fallback.apiKey,
    baseURL: process.env.MEMORY_USER_MEMORY_BENCHMARK_LOCOMO_AGENT_BASE_URL ?? fallback.baseURL,
    language: process.env.MEMORY_USER_MEMORY_BENCHMARK_LOCOMO_AGENT_LANGUAGE ?? fallback.language,
    model,
    provider,
  };
};

const parseLayerExtractorAgent = (fallbackModel: string): MemoryLayerExtractorConfig => {
  const apiKey = process.env.MEMORY_USER_MEMORY_LAYER_EXTRACTOR_API_KEY;
  const baseURL = process.env.MEMORY_USER_MEMORY_LAYER_EXTRACTOR_BASE_URL;
  const model = process.env.MEMORY_USER_MEMORY_LAYER_EXTRACTOR_MODEL || fallbackModel;
  const provider = process.env.MEMORY_USER_MEMORY_LAYER_EXTRACTOR_PROVIDER || DEFAULT_MINI_PROVIDER;
  // Keep this below the model hard limit; see the headroom notice above.
  const contextLimit = parseTokenLimitEnv(
    process.env.MEMORY_USER_MEMORY_LAYER_EXTRACTOR_CONTEXT_LIMIT,
  );

  const layers = MEMORY_LAYERS.reduce<Record<GlobalMemoryLayer, string>>(
    (acc, layer) => {
      const envKey = `MEMORY_USER_MEMORY_LAYER_EXTRACTOR_${layer.toUpperCase()}_MODEL`;
      const override = (process.env as Record<string, string | undefined>)[envKey];
      acc[layer] = override || model;

      return acc;
    },
    {} as Record<GlobalMemoryLayer, string>,
  );

  return {
    apiKey,
    baseURL,
    contextLimit,
    layers,
    model,
    provider,
  };
};

type MemoryEmbeddingModelSource =
  'MEMORY_USER_MEMORY_EMBEDDING_*' | 'DEFAULT_FILES_CONFIG' | 'built-in default';

interface DeploymentMemoryEmbeddingModel {
  model: string;
  provider: string;
  source: MemoryEmbeddingModelSource;
}

/**
 * Embedding model an explicit `DEFAULT_FILES_CONFIG=embedding_model=...` names. An unset variable
 * or one without `embedding_model` yields `undefined`. An invalid value is logged and ignored here
 * so the memory config (part of the client bootstrap) stays readable; file indexing still fails
 * loudly on it where it runs.
 */
const getFilesConfigEmbeddingModel = () => {
  const raw = knowledgeEnv.DEFAULT_FILES_CONFIG;
  if (!raw?.trim()) return undefined;

  try {
    return parseFilesConfig(raw).embeddingModel;
  } catch (error) {
    console.error(
      '[user-memory] ignoring invalid DEFAULT_FILES_CONFIG for memory embedding',
      error,
    );
    return undefined;
  }
};

/**
 * Deployment default of the user-memory embedding model, shared by background extraction and by
 * memory search / tool writes so both embed into the same vector space.
 *
 * Precedence:
 * 1. `MEMORY_USER_MEMORY_EMBEDDING_MODEL` / `MEMORY_USER_MEMORY_EMBEDDING_PROVIDER`
 * 2. `DEFAULT_FILES_CONFIG=embedding_model=<provider>/<model>`
 * 3. the built-in default
 *
 * A memory model without a memory provider keeps its historical provider, the layer extractor's.
 */
const resolveDeploymentMemoryEmbeddingModel = (
  layerExtractorProvider: string,
): DeploymentMemoryEmbeddingModel => {
  const envModel = process.env.MEMORY_USER_MEMORY_EMBEDDING_MODEL?.trim();
  const envProvider = process.env.MEMORY_USER_MEMORY_EMBEDDING_PROVIDER?.trim();
  const filesModel = getFilesConfigEmbeddingModel();
  const builtIn = DEFAULT_USER_MEMORY_EMBEDDING_MODEL_ITEM;

  if (envModel || envProvider) {
    return {
      model:
        envModel ||
        (filesModel && (!envProvider || filesModel.provider === envProvider)
          ? filesModel.model
          : builtIn.model),
      provider: envProvider || layerExtractorProvider,
      source: 'MEMORY_USER_MEMORY_EMBEDDING_*',
    };
  }

  if (filesModel?.model && filesModel.provider) {
    return {
      model: filesModel.model,
      provider: filesModel.provider,
      source: 'DEFAULT_FILES_CONFIG',
    };
  }

  return { model: builtIn.model, provider: builtIn.provider, source: 'built-in default' };
};

const loggedEmbeddingModels = new Set<string>();

/** Logs each distinct deployment embedding model once per process, so a restart shows the change. */
const logDeploymentMemoryEmbeddingModel = ({
  model,
  provider,
  source,
}: DeploymentMemoryEmbeddingModel) => {
  const key = `${provider}/${model} (${source})`;
  if (loggedEmbeddingModels.has(key)) return;
  loggedEmbeddingModels.add(key);
  console.info(`[user-memory] embedding model: ${key}`);
};

const parseEmbeddingAgent = (
  layerExtractorProvider: string,
  memoryAgentApiKey?: string,
): MemoryAgentConfig => {
  const resolved = resolveDeploymentMemoryEmbeddingModel(layerExtractorProvider);
  logDeploymentMemoryEmbeddingModel(resolved);

  // The memory agents' shared key only belongs to their own provider; a provider picked by
  // `DEFAULT_FILES_CONFIG` must use its own credentials instead of another provider's key.
  const inheritsApiKey =
    resolved.source === 'MEMORY_USER_MEMORY_EMBEDDING_*' ||
    resolved.provider.toLowerCase() === layerExtractorProvider.toLowerCase();

  return {
    apiKey:
      process.env.MEMORY_USER_MEMORY_EMBEDDING_API_KEY ??
      (inheritsApiKey ? memoryAgentApiKey : undefined),
    baseURL: process.env.MEMORY_USER_MEMORY_EMBEDDING_BASE_URL,
    // Embedding providers often have a smaller per-input limit than chat models.
    // Keep this below the provider's single-input embedding window.
    contextLimit: parseTokenLimitEnv(process.env.MEMORY_USER_MEMORY_EMBEDDING_CONTEXT_LIMIT),
    model: resolved.model,
    provider: resolved.provider,
  };
};

const parsePersonaWriterAgent = (
  fallbackModel: string,
  fallbackProvider?: string,
  fallbackApiKey?: string,
): MemoryAgentConfig => {
  const model = process.env.MEMORY_USER_MEMORY_PERSONA_WRITER_MODEL || fallbackModel;
  const provider =
    process.env.MEMORY_USER_MEMORY_PERSONA_WRITER_PROVIDER ||
    fallbackProvider ||
    DEFAULT_MINI_PROVIDER;

  return {
    apiKey: process.env.MEMORY_USER_MEMORY_PERSONA_WRITER_API_KEY ?? fallbackApiKey,
    baseURL: process.env.MEMORY_USER_MEMORY_PERSONA_WRITER_BASE_URL,
    // Keep this below the model hard limit; see the headroom notice above.
    contextLimit: parseTokenLimitEnv(process.env.MEMORY_USER_MEMORY_PERSONA_WRITER_CONTEXT_LIMIT),
    model,
    provider,
  };
};

const parseConsolidationAgent = (fallback: MemoryAgentConfig): MemoryAgentConfig => {
  const provider = process.env.MEMORY_USER_MEMORY_CONSOLIDATION_PROVIDER;
  // Credentials only carry over when the provider is not overridden to a different one.
  const inherit = !provider || provider.toLowerCase() === (fallback.provider || '').toLowerCase();

  return {
    apiKey:
      process.env.MEMORY_USER_MEMORY_CONSOLIDATION_API_KEY ??
      (inherit ? fallback.apiKey : undefined),
    baseURL:
      process.env.MEMORY_USER_MEMORY_CONSOLIDATION_BASE_URL ??
      (inherit ? fallback.baseURL : undefined),
    contextLimit: fallback.contextLimit,
    language: process.env.MEMORY_USER_MEMORY_CONSOLIDATION_LANGUAGE ?? fallback.language,
    model: process.env.MEMORY_USER_MEMORY_CONSOLIDATION_MODEL || fallback.model,
    provider: provider || fallback.provider,
  };
};

const parseExtractorAgentObservabilityS3 = () => {
  const accessKeyId = process.env.MEMORY_USER_MEMORY_EXTRACTOR_S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.MEMORY_USER_MEMORY_EXTRACTOR_S3_SECRET_ACCESS_KEY;
  const bucketName = process.env.MEMORY_USER_MEMORY_EXTRACTOR_S3_BUCKET_NAME;
  const region = process.env.MEMORY_USER_MEMORY_EXTRACTOR_S3_REGION;
  const endpoint = process.env.MEMORY_USER_MEMORY_EXTRACTOR_S3_ENDPOINT;
  const forcePathStyle = process.env.MEMORY_USER_MEMORY_EXTRACTOR_S3_FORCE_PATH_STYLE === 'true';
  const pathPrefix = process.env.MEMORY_USER_MEMORY_EXTRACTOR_S3_PATH_PREFIX;

  if (!accessKeyId || !secretAccessKey || !endpoint) {
    return {
      enabled: false,
    };
  }

  return {
    accessKeyId,
    bucketName,
    enabled: true,
    endpoint,
    forcePathStyle,
    pathPrefix,
    region,
    secretAccessKey,
  };
};

const sanitizeAgent = (agent?: MemoryAgentConfig): MemoryAgentPublicConfig | undefined => {
  if (!agent) return undefined;
  const sanitized: MemoryAgentConfig = { ...agent };
  delete sanitized.apiKey;

  return sanitized as MemoryAgentPublicConfig;
};

const parsePreferredList = (value?: string) =>
  value
    ?.split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

export const parseMemoryExtractionConfig = (): MemoryExtractionPrivateConfig => {
  const agentGateKeeper = parseGateKeeperAgent();
  const agentBenchmarkLoCoMo = parseBenchmarkLoCoMoAgent(agentGateKeeper);
  const agentLayerExtractor = parseLayerExtractorAgent(agentGateKeeper.model);
  const agentPersonaWriter = parsePersonaWriterAgent(agentGateKeeper.model);
  const agentConsolidation = parseConsolidationAgent(agentPersonaWriter);
  const nightlyHourRaw = process.env.MEMORY_USER_MEMORY_CONSOLIDATION_NIGHTLY_HOUR ?? '18';
  const consolidationNightlyHourUtc =
    /^\d+$/.test(nightlyHourRaw) && Number(nightlyHourRaw) < 24
      ? Number(nightlyHourRaw)
      : undefined;
  const embedding = parseEmbeddingAgent(
    agentLayerExtractor.provider || DEFAULT_MINI_PROVIDER,
    agentGateKeeper.apiKey || agentLayerExtractor.apiKey,
  );
  const extractorObservabilityS3 = parseExtractorAgentObservabilityS3();
  const featureFlags = {
    enableBenchmarkLoCoMo: process.env.MEMORY_USER_MEMORY_FEATURE_FLAG_BENCHMARK_LOCOMO === 'true',
  };
  const concurrencyRaw = process.env.MEMORY_USER_MEMORY_CONCURRENCY;
  const concurrency =
    concurrencyRaw !== undefined
      ? Number.isInteger(Number(concurrencyRaw)) && Number(concurrencyRaw) > 0
        ? Number(concurrencyRaw)
        : undefined
      : undefined;
  const processUserTopicsParallelism = parsePositiveIntegerEnv(
    process.env.MEMORY_USER_MEMORY_WORKFLOW_PROCESS_USER_TOPICS_PARALLELISM,
    DEFAULT_WORKFLOW_PROCESS_USER_TOPICS_PARALLELISM,
  );
  const maxTopicsPerUserPerRun = parsePositiveIntegerEnv(
    process.env.MEMORY_USER_MEMORY_WORKFLOW_MAX_TOPICS_PER_USER_PER_RUN,
    DEFAULT_WORKFLOW_MAX_TOPICS_PER_USER_PER_RUN,
  );

  const whitelistUsers = process.env.MEMORY_USER_MEMORY_WHITELIST_USERS?.split(',')
    .filter(Boolean)
    .map((s) => s.trim());

  const webhookHeaders = process.env.MEMORY_USER_MEMORY_WEBHOOK_HEADERS?.split(',')
    .filter(Boolean)
    .reduce<Record<string, string>>((acc, pair) => {
      const [key, value] = pair.split('=').map((s) => s.trim());
      if (key && value) {
        acc[key] = value;
      }
      return acc;
    }, {});

  const upstashWorkflowExtraHeaders = process.env.MEMORY_USER_MEMORY_WORKFLOW_EXTRA_HEADERS?.split(
    ',',
  )
    .filter(Boolean)
    .reduce<Record<string, string>>((acc, pair) => {
      const [key, value] = pair.split('=').map((s) => s.trim());
      if (key && value) {
        acc[key] = value;
      }
      return acc;
    }, {});

  const agentGateKeeperPreferredProviders = parsePreferredList(
    process.env.MEMORY_USER_MEMORY_GATEKEEPER_PREFERRED_PROVIDERS,
  );
  const agentGateKeeperPreferredModels = parsePreferredList(
    process.env.MEMORY_USER_MEMORY_GATEKEEPER_PREFERRED_MODELS,
  );
  const embeddingPreferredProviders = parsePreferredList(
    process.env.MEMORY_USER_MEMORY_EMBEDDING_PREFERRED_PROVIDERS,
  );
  const embeddingPreferredModels = parsePreferredList(
    process.env.MEMORY_USER_MEMORY_EMBEDDING_PREFERRED_MODELS,
  );
  const agentLayerExtractorPreferredProviders = parsePreferredList(
    process.env.MEMORY_USER_MEMORY_LAYER_EXTRACTOR_PREFERRED_PROVIDERS,
  );
  const agentLayerExtractorPreferredModels = parsePreferredList(
    process.env.MEMORY_USER_MEMORY_LAYER_EXTRACTOR_PREFERRED_MODELS,
  );
  const agentPersonaWriterPreferredProviders = parsePreferredList(
    process.env.MEMORY_USER_MEMORY_PERSONA_WRITER_PREFERRED_PROVIDERS,
  );
  const agentPersonaWriterPreferredModels = parsePreferredList(
    process.env.MEMORY_USER_MEMORY_PERSONA_WRITER_PREFERRED_MODELS,
  );

  return {
    agentBenchmarkLoCoMo,
    agentGateKeeper,
    agentGateKeeperPreferredModels,
    agentGateKeeperPreferredProviders,
    agentLayerExtractor,
    agentLayerExtractorPreferredModels,
    agentLayerExtractorPreferredProviders,
    agentConsolidation,
    consolidationNightlyHourUtc,
    agentPersonaWriter,
    agentPersonaWriterPreferredModels,
    agentPersonaWriterPreferredProviders,
    concurrency,
    embedding,
    embeddingPreferredModels,
    embeddingPreferredProviders,
    featureFlags,
    observabilityS3: extractorObservabilityS3,
    upstashWorkflowExtraHeaders,
    webhook: {
      baseUrl: process.env.MEMORY_USER_MEMORY_WEBHOOK_BASE_URL,
      headers: webhookHeaders,
    },
    whitelistUsers,
    workflow: {
      maxTopicsPerUserPerRun,
      processUserTopicsParallelism,
    },
  };
};

export const getPublicMemoryExtractionConfig = (): GlobalMemoryExtractionConfig => {
  const privateConfig = parseMemoryExtractionConfig();

  return {
    agentGateKeeper: sanitizeAgent(privateConfig.agentGateKeeper)!,
    agentLayerExtractor: {
      ...sanitizeAgent(privateConfig.agentLayerExtractor),
      layers: privateConfig.agentLayerExtractor.layers,
    },
    concurrency: privateConfig.concurrency,
    embedding: sanitizeAgent(privateConfig.embedding),
  };
};

/**
 * Provider and model that memory search and memory tool writes embed with: the deployment
 * default background extraction uses, so queries and stored memories share one vector space.
 */
export const getUserMemoryEmbeddingModel = (): { model: string; provider: string } => {
  const { embedding } = parseMemoryExtractionConfig();

  return {
    model: embedding.model,
    provider: embedding.provider || DEFAULT_USER_MEMORY_EMBEDDING_MODEL_ITEM.provider,
  };
};
