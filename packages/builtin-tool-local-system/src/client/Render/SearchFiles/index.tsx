import type { SearchFilesState } from '@lobechat/tool-runtime';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import SearchResult from './Result';

/** The files found. The query and the count are in the title row. */
const SearchFiles = memo<BuiltinRenderProps<any, SearchFilesState>>(
  ({ messageId, pluginError, pluginState }) => (
    <SearchResult
      messageId={messageId}
      pluginError={pluginError}
      searchResults={pluginState?.results}
    />
  ),
);

SearchFiles.displayName = 'SearchFiles';

export default SearchFiles;
