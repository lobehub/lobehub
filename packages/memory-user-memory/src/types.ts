import type {
  GenerateObjectPayload,
  ModelRuntime,
  OpenAIChatMessage,
} from '@lobechat/model-runtime';
import type { LayersEnum, MemorySourceType } from '@lobechat/types';

import type {
  ActivityExtractor,
  ContextExtractor,
  IdentityExtractor,
  PreferenceExtractor,
} from './extractors';

/**
 * Layers the extraction pipeline runs. `LayersEnum.Experience` only names legacy stored rows.
 */
export type MemoryExtractionLayer = Exclude<LayersEnum, 'experience'>;

export type MemoryExtractionAgent =
  | 'gatekeeper'
  | 'layer-activity'
  | 'layer-context'
  | 'layer-identity'
  | 'layer-preference'
  | 'user-persona';

export interface ExtractorRunOptions<RO> extends ExtractorOptions {
  contextProvider: MemoryContextProvider<{ topK?: number }>;
  existingIdentitiesContext?: string;
  gatekeeperLanguage?: string;
  resultRecorder?: MemoryResultRecorder<RO>;
}

export interface ExtractorOptions extends ExtractorTemplateProps {
  additionalMessages?: OpenAIChatMessage[];
  callbacks?: {
    onExtractError?: (agent: MemoryExtractionAgent, error: unknown) => Promise<void> | void;
    onExtractRequest?: (
      agent: MemoryExtractionAgent,
      request: GenerateObjectPayload,
    ) => Promise<void> | void;
    onExtractResponse?: <TOutput>(
      agent: MemoryExtractionAgent,
      response: TOutput,
    ) => Promise<void> | void;
  };
  messageIds?: string[];
  /**
   * S3 key of the parent memory job trace. When provided, propagated into
   * the per-call `llm_generation_tracing` row as `metadata.parent_memory_trace_key`,
   * giving offline analysis a backlink from a single generateObject call to the
   * job-level memory trace that spawned it.
   */
  parentMemoryTraceKey?: string;
  sourceId?: string;
  /** Stable ID shared by calls in an extraction task without a chat topic. */
  taskId?: string;
  /** Topic identity for extraction scoped to one chat topic. Leave unset for cross-topic sources. */
  topicId?: string;
  userId?: string;
}

export interface ExtractorTemplateProps {
  availableCategories?: string[];
  availableLabels?: string[];
  availableTags?: string[];
  language?: string;
  retrievedContexts?: string[];
  retrievedIdentitiesContext?: string;
  sessionDate?: string;
  topK?: number;
  username?: string;
}

export interface GatekeeperTemplateProps extends ExtractorTemplateProps {
  gateKeeperLanguage?: string;
}

export type GatekeeperOptions = Pick<
  ExtractorOptions,
  'retrievedContexts' | 'taskId' | 'topicId' | 'topK'
> & {
  additionalMessages?: OpenAIChatMessage[];
  callbacks?: ExtractorOptions['callbacks'];
  gateKeeperLanguage?: string;
};

export interface BaseExtractorDependencies {
  agent: MemoryExtractionAgent;
  model: string;
  modelRuntime: ModelRuntime;
}

export interface MemoryExtractionLLMConfig {
  embeddingsModel?: string;
  gateModel: string;
  layerModels: Partial<Record<MemoryExtractionLayer, string>>;
  provider?: string;
}

export interface MemoryExtractionJob {
  force?: boolean;
  layers?: LayersEnum[];
  source: MemorySourceType;
  sourceId: string;
  sourceUpdatedAt?: Date;
  userId: string;
}

export interface MemoryExtractionSourceMetadata {
  error?: string;
  lastConversationDigest?: string;
  lastProcessedAt?: string;
  lastProcessedMessageId?: string;
  status?: 'pending' | 'completed' | 'failed';
  version?: string;
}

export type ContextOptions<P extends Record<string, unknown>> = P;

export interface BuiltContext<T = Record<string, unknown>> {
  context: string;
  metadata: T;
  sourceId: string;
  userId: string;
}

export interface MemoryContextProvider<
  P extends Record<string, unknown> = Record<string, unknown>,
  R extends Record<string, unknown> = Record<string, unknown>,
> {
  buildContext: (userId: string, sourceId: string, options?: P) => Promise<BuiltContext<R>>;
}

export interface MemoryResultRecorder<T = Record<string, unknown>> {
  recordComplete: (job: MemoryExtractionJob, result: PersistedMemoryResult & T) => Promise<void>;
  recordFail?: (job: MemoryExtractionJob, error: Error) => Promise<void>;
}

export interface PersistedMemoryResult {
  createdIds: string[];
  layers: Partial<Record<LayersEnum, number>>;
}

export type MemoryExtractionLayerOutputs = Partial<{
  activity: {
    data?: Awaited<ReturnType<ActivityExtractor['structuredCall']>>;
    error?: unknown;
  };
  context: {
    data?: Awaited<ReturnType<ContextExtractor['structuredCall']>>;
    error?: unknown;
  };
  identity: {
    data?: Awaited<ReturnType<IdentityExtractor['structuredCall']>>;
    error?: unknown;
  };
  preference: {
    data?: Awaited<ReturnType<PreferenceExtractor['structuredCall']>>;
    error?: unknown;
  };
}>;

export interface GatekeeperDecision {
  activity: MemoryLayerDecision;
  context: MemoryLayerDecision;
  identity: MemoryLayerDecision;
  preference: MemoryLayerDecision;
}

export interface MemoryLayerDecision {
  reasoning: string;
  shouldExtract: boolean;
}

export interface MemoryExtractionResult {
  decision: GatekeeperDecision;
  inputs: {
    retrievedContexts?: string[];
    retrievedIdentitiesContext?: string;
  };
  layers: MemoryExtractionLayer[];
  outputs: MemoryExtractionLayerOutputs;
  processedCounts: number;
  processedErrorsCount: Record<MemoryExtractionLayer, number>;
  processedLayersCount: Record<MemoryExtractionLayer, number>;
}

export interface TemplateProps {
  [key: string]: unknown;
}

export interface PersonaTemplateProps extends ExtractorTemplateProps {
  existingPersona?: string;
  personaNotes?: string;
  recentEvents?: string;
  retrievedMemories?: string;
  userProfile?: string;
}

export interface PersonaExtractorOptions extends ExtractorOptions, PersonaTemplateProps {
  /** Extra metadata merged onto the model call (e.g. platform billing markers). */
  metadata?: Record<string, unknown>;
}

export interface UserPersonaExtractionResult {
  diff?: string | null;
  memoryIds?: string[];
  persona: string;
  reasoning?: string | null;
  sourceIds?: string[];
  tagline?: string | null;
}
