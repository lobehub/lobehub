import { browserless } from './browserless';
import { deepseek } from './deepseek';
import { exa } from './exa';
import { firecrawl } from './firecrawl';
import { jina } from './jina';
import { naive } from './naive';
import { search1api } from './search1api';
import { tavily } from './tavily';
import { tinyfish } from './tinyfish';

export const crawlImpls = {
  browserless,
  deepseek,
  exa,
  firecrawl,
  jina,
  naive,
  search1api,
  tavily,
  tinyfish,
};

export type CrawlImplType = keyof typeof crawlImpls;
