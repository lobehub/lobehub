export interface SerpWizSearchParameters {
  cr?: string;
  gl?: string;
  hl?: string;
  lr?: string;
  page?: number;
  q: string;
  tbs?: string;
}

interface SerpWizResult {
  date?: string;
  description?: string;
  position: number;
  rank?: number;
  title: string;
  url: string;
}

export interface SerpWizResponse {
  ads?: any[];
  knowledge_panel?: any;
  next_page?: number | null;
  related_keywords?: any;
  results?: SerpWizResult[];
  search_term?: string;
  top_stories?: any[];
}
