export interface ContextSearchParameters {
  index: {
    date?: {
      from?: string;
    };
    id: 'news' | 'web';
  };
  limit?: number;
  query: string;
}

export interface ContextSearchResult {
  description?: string | null;
  published_at?: string | null;
  title?: string | null;
  url: string;
}

export interface ContextSearchResponse {
  results?: ContextSearchResult[];
}
