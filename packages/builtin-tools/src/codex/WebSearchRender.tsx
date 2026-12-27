'use client';

import {
  ToolResult,
  ToolResultList,
  ToolResultOutput,
  ToolResultRow,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import { type CodexWebSearchArgs, getWebSearchOutput, getWebSearchResults } from './webSearchUtils';

const WebSearchRender = memo<BuiltinRenderProps<CodexWebSearchArgs, CodexWebSearchArgs>>(
  ({ args, content, pluginState }) => {
    const argResults = getWebSearchResults(args, content);
    const results = argResults.length > 0 ? argResults : getWebSearchResults(pluginState);
    const output = results.length > 0 ? '' : getWebSearchOutput(content);

    if (results.length === 0 && !output) return null;

    return (
      <ToolResult>
        {results.length > 0 && (
          <ToolResultList maxHeight={280}>
            {results.map(({ snippet, title, url }, index) => (
              <ToolResultRow
                description={[url, snippet].filter(Boolean).join(' · ')}
                key={url || `${title}-${index}`}
                title={
                  url ? (
                    <a href={url} rel={'noreferrer'} style={{ color: 'inherit' }} target={'_blank'}>
                      {title}
                    </a>
                  ) : (
                    title
                  )
                }
              />
            ))}
          </ToolResultList>
        )}
        {output && <ToolResultOutput>{output}</ToolResultOutput>}
      </ToolResult>
    );
  },
);

WebSearchRender.displayName = 'CodexWebSearchRender';

export default WebSearchRender;
