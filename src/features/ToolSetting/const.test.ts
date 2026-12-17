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
import { isValidElement, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { getChannelDisplayName, getChannelIcon } from './const';

const iconOf = (id: string, size?: number) => {
  const node = getChannelIcon(id, size);
  expect(isValidElement(node)).toBe(true);
  return node as ReactElement<{ icon?: unknown; size?: number }>;
};

describe('getChannelDisplayName', () => {
  it('returns the display name for known channels and falls back to the raw id', () => {
    expect(getChannelDisplayName('brave')).toBe('Brave');
    expect(getChannelDisplayName('searxng')).toBe('SearXNG');
    expect(getChannelDisplayName('unknown-provider')).toBe('unknown-provider');
  });
});

describe('getChannelIcon', () => {
  it.each([
    ['anspire', Anspire.Avatar],
    ['bing', Bing.Avatar],
    ['bocha', Bocha.Avatar],
    ['brave', Brave.Avatar],
    ['browserless', Browserless.Avatar],
    ['deepseek', DeepSeek.Avatar],
    ['exa', Exa.Avatar],
    ['firecrawl', Firecrawl.Avatar],
    ['google', Google.Avatar],
    ['jina', Jina.Avatar],
    ['kagi', Kagi.Avatar],
    ['search1api', Search1API.Avatar],
    ['searxng', SearXNG.Avatar],
    ['tavily', Tavily.Avatar],
  ])('renders the official brand avatar for %s', (id, expectedAvatar) => {
    const node = iconOf(id, 24);
    expect(node.type).toBe(expectedAvatar);
    expect(node.props.size).toBe(24);
  });

  it('falls back to the generic globe icon for channels without a brand avatar', () => {
    for (const id of ['naive', 'unknown-provider']) {
      const node = iconOf(id);
      expect(node.type).toBe(Icon);
      expect(node.props.icon).toBe(Globe);
      expect(node.props.size).toBe(16);
    }
  });
});
