import { browserless } from './browserless';
import { deepseek } from './deepseek';
import { exa } from './exa';
import { firecrawl } from './firecrawl';
import { jina } from './jina';
import { naive } from './naive';
import { search1api } from './search1api';
import { serpapi } from './serpapi';
import { tavily } from './tavily';

export const crawlImpls = {
  browserless,
  deepseek,
  exa,
  firecrawl,
  jina,
  naive,
  search1api,
  serpapi,
  tavily,
};

export type CrawlImplType = keyof typeof crawlImpls;
