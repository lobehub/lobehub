import type { CrawlMultiPagesQuery, CrawlUniformResult } from '../crawler';

export type ImageSearchMode = 'text_to_image' | 'image_to_image';

declare module '../builtin' {
  interface BuiltinToolResolveContext {
    /**
     * Image-search modes supported by the enabled search providers. Omitted when
     * the caller does not know the server-side provider capabilities yet.
     */
    searchImageModes?: readonly ImageSearchMode[];
  }
}

export interface SearchImageRegion {
  x_max?: number;
  x_min?: number;
  y_max?: number;
  y_min?: number;
}

export interface SearchImageInput {
  base64?: string;
  region?: SearchImageRegion;
  url?: string;
}

export interface SearchParams {
  image?: SearchImageInput;
  searchCategories?: string[];
  searchEngines?: string[];
  searchTimeRange?: string;
}

export interface SearchQuery extends SearchParams {
  query: string;
}

export const SEARCH_SEARXNG_NOT_CONFIG = 'SearXNG is not configured';

export interface SearchContent {
  content?: string;
  /** Alt text describing the image itself. */
  imageAlt?: string;
  /** Legacy snake_case image URL kept for SearXNG consumers. */
  img_src?: string;
  /** Display image URL. */
  imgSrc?: string;
  publishedDate?: string | null;
  thumbnail?: string | null;
  title: string;
  url: string;
}

export interface UniformSearchResult {
  category?: string;
  content: string;
  engines: string[];
  /**
   * Used for video results
   */
  iframeSrc?: string;
  /** Alt text describing the image itself, distinct from the source page title. */
  imageAlt?: string;
  imgSrc?: string;
  parsedUrl: string;
  publishedDate?: string;
  score: number;
  thumbnail?: string;
  title: string;
  url: string;
}

export interface UniformSearchResponse {
  costTime: number;
  errorDetail?: string;
  query: string;
  /**
   * How many hits `results` held, pinned by the read-path projector before it
   * drops them. The collapsed chip shows only this number; the card hydrates
   * the real hits when the row is expanded.
   */
  resultCount?: number;
  resultNumbers: number;
  results: UniformSearchResult[];
}

export interface SearchServiceImpl {
  crawlPages: (
    params: CrawlMultiPagesQuery,
    options?: { signal?: AbortSignal },
  ) => Promise<{ results: CrawlUniformResult[] }>;
  readonly imageSearchModes?: readonly ImageSearchMode[];
  webSearch: (
    params: SearchQuery,
    options?: { signal?: AbortSignal },
  ) => Promise<UniformSearchResponse>;
}
