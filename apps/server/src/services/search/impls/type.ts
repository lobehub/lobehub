import { type SearchParams, type UniformSearchResponse } from '@lobechat/types';

/**
 * Search service implementation interface.
 */
export interface SearchServiceImpl {
  /**
   * Whether this provider has what it needs to run (its API key, or SearXNG's
   * instance URL). Optional: a provider that needs no configuration, or one
   * that predates this field, counts as configured.
   *
   * It exists so the service can tell "nobody configured a search provider"
   * apart from "the providers failed", without reading provider error
   * messages — those may carry keys and are never surfaced.
   */
  isConfigured?: () => boolean;

  /**
   * Query for search results
   */
  query: (query: string, params?: SearchParams) => Promise<UniformSearchResponse>;

  /**
   * The provider selects the best engine itself. Do not forward explicit engine
   * restrictions or retry by removing them.
   */
  useAutoSearchEngineSelection?: boolean;
}
