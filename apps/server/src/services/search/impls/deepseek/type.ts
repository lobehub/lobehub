import type { SearchImageRegion } from '@lobechat/types';

export interface DeepSeekSearchParameters {
  count?: number;
  image?: {
    base64?: string;
    region?: SearchImageRegion;
    url?: string;
  };
  localization?: string;
  need_content?: boolean;
  ori_question?: string;
  query?: string;
  type?: 'image_to_image' | 'text' | 'text_to_image';
}

interface DeepSeekSearchResult {
  /**
   * 0-4, -1 when unknown; >= 3 is highly authoritative
   */
  authority?: number;
  content?:
    | string
    | {
        img_alt?: string;
        img_url?: string;
        text?: string;
        type: string;
      }[];
  /**
   * UTC RFC 3339
   */
  date?: string | null;
  image?: {
    image_alt?: string;
    originurl?: string;
    thumbnail_url?: string | null;
    url?: string | null;
  };
  /**
   * 0-3; >= 1.5 is high quality
   */
  rerank_score?: number;
  site_icon?: string | null;
  site_name?: string | null;
  /**
   * ~100-200 characters, for display
   */
  snippet?: string;
  /**
   * ~600-800 characters, for the model to read
   */
  summary?: string;
  title?: string;
  url: string;
}

export interface DeepSeekSearchResponse {
  results: DeepSeekSearchResult[];
}
