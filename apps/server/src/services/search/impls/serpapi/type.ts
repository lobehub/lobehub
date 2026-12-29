export interface SerpApiSearchResult {
  date?: string;
  iso_date?: string;
  link?: string;
  snippet?: string;
  title?: string;
}

interface SerpApiNewsResult extends SerpApiSearchResult {
  highlight?: SerpApiSearchResult;
  stories?: SerpApiSearchResult[];
}

export interface SerpApiSearchResponse {
  error?: string;
  news_results?: SerpApiNewsResult[];
  organic_results?: SerpApiSearchResult[];
  organic_results_state?: string;
  search_information?: { news_results_state?: string; organic_results_state?: string };
  search_metadata?: { status?: string };
}
