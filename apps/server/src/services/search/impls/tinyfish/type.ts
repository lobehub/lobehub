export interface TinyFishSearchParameters {
  domain_type?: 'news' | 'research_paper' | 'web';
  language?: string;
  location?: string;
  page?: number;
  pub_year_min?: number;
  query: string;
  recency_minutes?: number;
}

interface TinyFishResult {
  date?: string | null;
  position?: number;
  site_name?: string | null;
  snippet?: string | null;
  title?: string | null;
  url: string;
}

export interface TinyFishResponse {
  page?: number;
  query: string;
  results?: TinyFishResult[];
  total_results?: number;
}
