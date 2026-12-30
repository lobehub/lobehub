import type {
  AgentProfile,
  AssistantMarketSource,
  BuiltinToolContext,
  DiscoverAssistantDetail,
  HeterogeneousProviderConfig,
  LobeAgentConfig,
  MetaData,
} from '@lobechat/types';
import type { PartialDeep } from 'type-fest';

// ==================== Service Interfaces ====================

/** The agent whose run calls a tool, recorded as the creator of the agents it makes. */
export type AgentToolCaller = Pick<BuiltinToolContext, 'agentId' | 'operationId'>;

/**
 * Interface for agent service operations
 * Can be implemented by client-side or server-side services
 */
export interface IAgentService {
  countAgents: (params?: { includeInbox?: boolean; keyword?: string }) => Promise<number>;
  createAgent: (params: { config: Record<string, unknown>; creator?: AgentToolCaller }) => Promise<{
    agentId?: string;
  }>;
  duplicateAgent: (
    agentId: string,
    newTitle?: string,
    creator?: AgentToolCaller,
  ) => Promise<{ agentId: string } | null>;
  getAgentConfigById: (agentId: string) => Promise<LobeAgentConfig | null>;
  queryAgents: (params: {
    includeInbox?: boolean;
    keyword?: string;
    limit?: number;
    offset?: number;
  }) => Promise<
    Array<{
      avatar?: string | null;
      backgroundColor?: string | null;
      description?: string | null;
      heteroType?: HeterogeneousProviderConfig['type'];
      id: string;
      name?: string | null;
      title?: string | null;
    }>
  >;
  removeAgent: (agentId: string) => Promise<unknown>;
}

/**
 * Interface for discover/marketplace service operations
 */
export interface IDiscoverService {
  getAssistantDetail?: (params: {
    identifier: string;
    locale?: string;
    source?: AssistantMarketSource;
    version?: string;
  }) => Promise<DiscoverAssistantDetail | undefined>;
  getAssistantList: (params: { category?: string; pageSize?: number; q?: string }) => Promise<{
    items: Array<{
      avatar?: string;
      backgroundColor?: string;
      description?: string;
      identifier: string;
      title?: string;
    }>;
    totalCount: number;
  }>;
  getMcpList: (params: { category?: string; pageSize?: number; q?: string }) => Promise<{
    items: Array<{
      author?: string;
      cloudEndPoint?: string;
      description?: string;
      haveCloudEndpoint?: boolean;
      icon?: string;
      identifier: string;
      name: string;
      tags?: string[];
    }>;
    totalCount: number;
  }>;
}

/**
 * Required services for AgentManagerRuntime
 * Services must be injected for runtime-agnostic usage
 */
export interface AgentManagerRuntimeServices {
  /**
   * Agent service for CRUD operations
   */
  agentService: IAgentService;
  /**
   * Discover service for marketplace operations
   */
  discoverService: IDiscoverService;
}

// ==================== Agent CRUD Types ====================

export interface CreateAgentParams {
  avatar?: string;
  backgroundColor?: string;
  description?: string;
  model?: string;
  /** What people call the agent; `title` is its role */
  name?: string;
  openingMessage?: string;
  openingQuestions?: string[];
  plugins?: string[];
  provider?: string;
  systemRole?: string;
  tags?: string[];
  title: string;
}

export interface CreateAgentState {
  agentId?: string;
  error?: string;
  sessionId?: string;
  success: boolean;
}

export interface UpdateAgentConfigParams {
  config?: PartialDeep<LobeAgentConfig>;
  meta?: Partial<MetaData>;
  /** Character card; replaces the stored one as a whole, and `{}` clears it. */
  profile?: AgentProfile;
  togglePlugin?: {
    enabled?: boolean;
    pluginId: string;
  };
}

export interface UpdateAgentConfigState {
  config?: {
    newValues: Record<string, unknown>;
    previousValues: Record<string, unknown>;
    updatedFields: string[];
  };
  meta?: {
    newValues: Partial<MetaData>;
    previousValues: Partial<MetaData>;
    updatedFields: string[];
  };
  profile?: {
    newValue: AgentProfile;
    previousValue?: AgentProfile;
  };
  success: boolean;
  togglePlugin?: {
    enabled: boolean;
    pluginId: string;
  };
}

export interface DeleteAgentState {
  agentId: string;
  success: boolean;
}

// ==================== Search Types ====================

export type SearchAgentSource = 'user' | 'market' | 'all';

export interface SearchAgentParams {
  category?: string;
  keyword?: string;
  limit?: number;
  /** Number of workspace agents to skip, for paginating beyond the per-call limit */
  offset?: number;
  source?: SearchAgentSource;
}

export interface AgentSearchItem {
  avatar?: string;
  backgroundColor?: string;
  description?: string;
  /**
   * Heterogeneous agent runtime type (e.g. `claude-code`, `codex`), set only when
   * the agent delegates execution to an external CLI/device runtime. Absent for
   * normal model-runtime agents.
   */
  heteroType?: HeterogeneousProviderConfig['type'];
  id: string;
  isMarket?: boolean;
  /** User-facing display name; `title` is the agent's role */
  name?: string;
  title?: string;
}

export interface SearchAgentState {
  agents: AgentSearchItem[];
  /** Whether more workspace agents exist beyond the returned page */
  hasMore?: boolean;
  keyword?: string;
  /** The offset used for this page of workspace agents */
  offset?: number;
  source: SearchAgentSource;
  /** Real total of matching agents across the searched sources (not just the returned page) */
  totalCount: number;
}

// ==================== Models Types ====================

export interface GetAvailableModelsParams {
  providerId?: string;
}

export interface AvailableModel {
  abilities?: {
    files?: boolean;
    functionCall?: boolean;
    reasoning?: boolean;
    vision?: boolean;
  };
  description?: string;
  id: string;
  name: string;
}

export interface AvailableProvider {
  id: string;
  models: AvailableModel[];
  name: string;
}

export interface GetAvailableModelsState {
  providers: AvailableProvider[];
}

// ==================== Prompt Types ====================

export interface UpdatePromptParams {
  prompt: string;
  streaming?: boolean;
}

export interface UpdatePromptState {
  newPrompt: string;
  previousPrompt?: string;
  success: boolean;
}

// ==================== Plugin/Tools Types ====================

export interface SearchMarketToolsParams {
  category?: string;
  pageSize?: number;
  query?: string;
}

export interface MarketToolItem {
  author?: string;
  cloudEndPoint?: string;
  description?: string;
  haveCloudEndpoint?: boolean;
  icon?: string;
  identifier: string;
  installed?: boolean;
  name: string;
  tags?: string[];
}

export interface SearchMarketToolsState {
  query?: string;
  tools: MarketToolItem[];
  totalCount: number;
}

export interface InstallPluginParams {
  identifier: string;
  source: 'market' | 'official';
}

export interface InstallPluginState {
  awaitingApproval?: boolean;
  error?: string;
  installed: boolean;
  isComposio?: boolean;
  isLobehubSkill?: boolean;
  pluginId: string;
  pluginName?: string;
  redirectUrl?: string;
  serverName?: string;
  serverStatus?: 'connected' | 'pending_auth' | 'error' | 'not_connected';
  success: boolean;
}
