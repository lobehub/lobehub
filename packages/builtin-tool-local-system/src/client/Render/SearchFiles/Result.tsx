import { useToolRenderCapabilities } from '@lobechat/shared-tool-ui';
import { ToolResult, ToolResultEmpty, ToolResultList } from '@lobechat/shared-tool-ui/tool-result';
import type { ChatMessagePluginError } from '@lobechat/types';
import { Flexbox, Skeleton } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import FileItem from '../../components/FileItem';

interface SearchFilesProps {
  messageId: string;
  pluginError: ChatMessagePluginError;
  searchResults?: Array<{ isDirectory?: boolean; name?: string; path: string; size?: number }>;
}

const SearchFiles = memo<SearchFilesProps>(({ searchResults = [], messageId }) => {
  const { isLoading } = useToolRenderCapabilities();
  const { t } = useTranslation('tool');
  const loading = isLoading?.(messageId);

  if (loading) {
    return (
      <Flexbox gap={4}>
        <Skeleton height={16} />
        <Skeleton height={16} />
        <Skeleton height={16} />
        <Skeleton height={16} />
      </Flexbox>
    );
  }

  if (searchResults.length === 0) {
    return (
      <ToolResult>
        <ToolResultEmpty>{t('search.emptyResult')}</ToolResultEmpty>
      </ToolResult>
    );
  }

  return (
    <ToolResult>
      <ToolResultList>
        {searchResults.map((item) => (
          <FileItem key={item.path} {...item} />
        ))}
      </ToolResultList>
    </ToolResult>
  );
});

SearchFiles.displayName = 'SearchFiles';

export default SearchFiles;
