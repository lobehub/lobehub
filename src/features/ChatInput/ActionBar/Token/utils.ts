import type { LobeAgentChatConfig, RuntimeEnvMode } from '@lobechat/types';

interface ToolContextRefreshKeyOptions {
  agentId?: string;
  enableAgentMode?: boolean;
  hasEnabledKnowledgeBases?: boolean;
  isModelBuiltinSearchInternal?: boolean;
  isModelHasBuiltinSearch?: boolean;
  isProviderHasBuiltinSearch?: boolean;
  memoryEnabled?: boolean;
  runtimeMode?: RuntimeEnvMode;
  searchMode?: LobeAgentChatConfig['searchMode'];
  useModelBuiltinSearch?: boolean;
}

export const getToolContextRefreshKey = ({
  agentId,
  enableAgentMode,
  hasEnabledKnowledgeBases,
  isModelBuiltinSearchInternal,
  isModelHasBuiltinSearch,
  isProviderHasBuiltinSearch,
  memoryEnabled,
  runtimeMode,
  searchMode,
  useModelBuiltinSearch,
}: ToolContextRefreshKeyOptions) =>
  [
    agentId || '',
    enableAgentMode === false ? 'chat' : 'agent',
    searchMode || 'auto',
    useModelBuiltinSearch ? 'model-search' : 'app-search',
    memoryEnabled ? 'memory-on' : 'memory-off',
    hasEnabledKnowledgeBases ? 'knowledge-on' : 'knowledge-off',
    runtimeMode || 'none',
    isProviderHasBuiltinSearch ? 'provider-search-on' : 'provider-search-off',
    isModelHasBuiltinSearch ? 'model-search-on' : 'model-search-off',
    isModelBuiltinSearchInternal ? 'internal-search-on' : 'internal-search-off',
  ].join('|');

interface ContextWindowTagVisibilityOptions {
  /** The user's "Always show context window usage" setting. */
  alwaysShow: boolean;
  maxTokens: number;
  totalToken: number;
}

/**
 * Whether the composer shows the context-window tag for this usage. It stays
 * quiet until context pressure is real (over half the window), unless the user
 * always wants it. Whether the model has a window at all is gated upstream.
 */
export const isContextWindowTagVisible = ({
  alwaysShow,
  maxTokens,
  totalToken,
}: ContextWindowTagVisibilityOptions) =>
  alwaysShow || !(maxTokens > 0 && totalToken / maxTokens <= 0.5);
