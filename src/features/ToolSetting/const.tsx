import {
  Anspire,
  Bing,
  Bocha,
  Brave,
  Browserless,
  DeepSeek,
  Exa,
  Firecrawl,
  Google,
  Jina,
  Kagi,
  Search1API,
  SearXNG,
  Tavily,
} from '@lobehub/icons';
import { Icon } from '@lobehub/ui';
import { Globe } from 'lucide-react';
import type { ReactNode } from 'react';

import { ICON_SIZE } from '@/const/iconSize';

/**
 * Static display names for known web-browsing channel ids. Unknown ids fall
 * back to their raw id, so the picker keeps working when the server enables a
 * channel the client doesn't know about yet.
 */
const CHANNEL_DISPLAY_NAME: Record<string, string> = {
  anspire: 'Anspire',
  bing: 'Bing',
  bocha: 'Bocha',
  brave: 'Brave',
  browserless: 'Browserless',
  deepseek: 'DeepSeek',
  exa: 'Exa',
  firecrawl: 'Firecrawl',
  google: 'Google',
  jina: 'Jina',
  kagi: 'Kagi',
  naive: 'Naive',
  search1api: 'Search1API',
  searxng: 'SearXNG',
  tavily: 'Tavily',
};

export const getChannelDisplayName = (id: string): string => CHANNEL_DISPLAY_NAME[id] ?? id;

/**
 * Brand avatars for channels that ship an official icon in `@lobehub/icons`.
 * Channels without a brand icon render a generic globe glyph.
 */
export const getChannelIcon = (id: string, size = ICON_SIZE.xxl): ReactNode => {
  switch (id) {
    case 'anspire': {
      return <Anspire.Avatar size={size} />;
    }
    case 'bing': {
      return <Bing.Avatar size={size} />;
    }
    case 'bocha': {
      return <Bocha.Avatar size={size} />;
    }
    case 'brave': {
      return <Brave.Avatar size={size} />;
    }
    case 'browserless': {
      return <Browserless.Avatar size={size} />;
    }
    case 'deepseek': {
      return <DeepSeek.Avatar size={size} />;
    }
    case 'exa': {
      return <Exa.Avatar size={size} />;
    }
    case 'firecrawl': {
      return <Firecrawl.Avatar size={size} />;
    }
    case 'google': {
      return <Google.Avatar size={size} />;
    }
    case 'jina': {
      return <Jina.Avatar size={size} />;
    }
    case 'kagi': {
      return <Kagi.Avatar size={size} />;
    }
    case 'search1api': {
      return <Search1API.Avatar size={size} />;
    }
    case 'searxng': {
      return <SearXNG.Avatar size={size} />;
    }
    case 'tavily': {
      return <Tavily.Avatar size={size} />;
    }
    default: {
      return <Icon icon={Globe} size={size - 8} style={{ opacity: 0.6 }} />;
    }
  }
};
