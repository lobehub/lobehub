import { useToolRenderCapabilities } from '@lobechat/shared-tool-ui';
import { ToolResult, ToolResultEmpty, ToolResultList } from '@lobechat/shared-tool-ui/tool-result';
import type { ChatMessagePluginError } from '@lobechat/types';
import { Flexbox, Skeleton } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import FileItem from '../../components/FileItem';

interface SearchFilesProps {
  listResults?: Array<{ isDirectory: boolean; name: string; path?: string; size?: number }>;
  messageId: string;
  pluginError: ChatMessagePluginError;
}

const SearchFiles = memo<SearchFilesProps>(({ listResults = [], messageId }) => {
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

  if (listResults.length === 0) {
    return (
      <ToolResult>
        <ToolResultEmpty>{t('localFiles.listFiles.emptyDirectory')}</ToolResultEmpty>
      </ToolResult>
    );
  }

  return (
    <ToolResult>
      <ToolResultList>
        {listResults.map((item) => (
          <FileItem key={item.path || item.name} {...item} showTime />
        ))}
      </ToolResultList>
    </ToolResult>
  );
});

SearchFiles.displayName = 'SearchFiles';

export default SearchFiles;
