import { ToolResult, ToolResultLoadingRows } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinPlaceholderProps, SearchQuery } from '@lobechat/types';
import { memo } from 'react';

export const Search = memo<BuiltinPlaceholderProps<SearchQuery>>(() => (
  <ToolResult>
    <ToolResultLoadingRows rows={5} />
  </ToolResult>
));

Search.displayName = 'WebSearchPlaceholder';
