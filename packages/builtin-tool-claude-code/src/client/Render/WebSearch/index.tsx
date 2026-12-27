'use client';

import {
  ToolResult,
  ToolResultList,
  ToolResultOutput,
  ToolResultRow,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { WebSearchArgs, WebSearchPluginState, WebSearchResult } from '../../../types';

const getWebSearchHostname = (link: string): string | undefined => {
  try {
    const url = new URL(link);
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.hostname || undefined
      : undefined;
  } catch {
    return;
  }
};

const isWebSearchResult = (value: unknown): value is WebSearchResult => {
  if (!value || typeof value !== 'object') return false;

  const { link } = value as Partial<WebSearchResult>;
  return typeof link === 'string' && !!getWebSearchHostname(link);
};

const WebSearch = memo<BuiltinRenderProps<WebSearchArgs, WebSearchPluginState>>(
  ({ content, pluginState }) => {
    const results = pluginState?.results?.filter(isWebSearchResult) ?? [];

    if (results.length === 0) {
      if (!content) return null;

      return (
        <ToolResult>
          <ToolResultOutput>{content}</ToolResultOutput>
        </ToolResult>
      );
    }

    return (
      <ToolResult>
        <ToolResultList maxHeight={280}>
          {results.map(({ link, snippet, title }, index) => {
            const hostname = getWebSearchHostname(link) || link;

            return (
              <ToolResultRow
                description={[title && hostname, snippet].filter(Boolean).join(' · ')}
                key={`${link}-${index}`}
                title={
                  <a href={link} rel={'noreferrer'} style={{ color: 'inherit' }} target={'_blank'}>
                    {title || hostname}
                  </a>
                }
              />
            );
          })}
        </ToolResultList>
      </ToolResult>
    );
  },
);

WebSearch.displayName = 'ClaudeCodeWebSearch';

export default WebSearch;
