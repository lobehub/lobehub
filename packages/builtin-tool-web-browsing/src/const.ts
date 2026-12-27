import {
  CodeIcon,
  FileIcon,
  FlaskConicalIcon,
  ImageIcon,
  MapIcon,
  MusicIcon,
  NewspaperIcon,
  SearchIcon,
  Share2Icon,
  VideoIcon,
} from 'lucide-react';

export const CATEGORY_ICON_MAP: Record<string, any> = {
  files: FileIcon,
  general: SearchIcon,
  images: ImageIcon,
  it: CodeIcon,
  map: MapIcon,
  music: MusicIcon,
  news: NewspaperIcon,
  science: FlaskConicalIcon,
  social_media: Share2Icon,
  videos: VideoIcon,
};

export const ENGINE_ICON_MAP: Record<string, string> = {
  'arxiv': 'https://icons.duckduckgo.com/ip3/arxiv.org.ico',
  'bilibili': 'https://icons.duckduckgo.com/ip3/bilibili.com.ico',
  'bing': 'https://icons.duckduckgo.com/ip3/www.bing.com.ico',
  'bing news': 'https://icons.duckduckgo.com/ip3/www.bing.com.ico',
  'brave': 'https://icons.duckduckgo.com/ip3/brave.com.ico',
  'brave.news': 'https://icons.duckduckgo.com/ip3/brave.com.ico',
  'duckduckgo': 'https://icons.duckduckgo.com/ip3/www.duckduckgo.com.ico',
  'github': 'https://icons.duckduckgo.com/ip3/github.com.ico',
  'google': 'https://icons.duckduckgo.com/ip3/google.com.ico',
  'google scholar': 'https://icons.duckduckgo.com/ip3/scholar.google.com.ico',
  'npm': 'https://icons.duckduckgo.com/ip3/npmjs.com.ico',
  'openairepublications': 'https://icons.duckduckgo.com/ip3/doi.org.ico',
  'pubmed': 'https://icons.duckduckgo.com/ip3/pubmed.ncbi.nlm.nih.gov.ico',
  'qwant': 'https://icons.duckduckgo.com/ip3/www.qwant.com.ico',
  'sogou wechat': 'https://icons.duckduckgo.com/ip3/weixin.sogou.com.ico',
  'youtube': 'https://icons.duckduckgo.com/ip3/youtube.com.ico',
};

/** Maximum serialized crawl result, including all pages, XML escaping and paging notices. */
export const CRAWL_CONTENT_LIMITED_COUNT = 25_000;
export const CRAWL_MAX_URLS = 12;
/** Maximum raw byte size for reference images converted to base64 for image-to-image search. */
export const IMAGE_TO_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Largest crawled page saved as a document. Saving parses the page into a headless
 * editor snapshot synchronously on the main thread, at roughly 9 ms per 1,000
 * characters of Markdown on a developer machine (and several times that on a busy
 * server), so a 700,000-character docs page blocked the event loop for close to a
 * minute. 100,000 characters keeps one save at about a second locally. A longer page
 * is still returned to the model the same way, just not saved, so the window notice
 * does not point at a saved copy.
 */
export const CRAWL_SAVE_MAX_CHARS = 100_000;

export const SEARCH_ITEM_LIMITED_COUNT = 30;
