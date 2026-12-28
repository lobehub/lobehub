import { ICON_SIZE } from '@lobechat/const/iconSize';
import {
  ToolResult,
  ToolResultEmpty,
  ToolResultList,
  ToolResultRow,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { MaterialFileTypeIcon } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { listSearchHits } from '../../../searchHits';
import type { SearchKnowledgeBaseArgs, SearchKnowledgeBaseState } from '../../../types';

const SearchKnowledgeBase = memo<
  BuiltinRenderProps<SearchKnowledgeBaseArgs, SearchKnowledgeBaseState>
>(({ pluginState }) => {
  const { t } = useTranslation('plugin');
  const hits = listSearchHits(pluginState);

  if (hits.length === 0)
    return (
      <ToolResult>
        <ToolResultEmpty>
          {t(
            // Nothing was searched — saying "No results" would read as "the files
            // don't contain it" when the agent simply has no library to look in.
            pluginState?.scope === 'none'
              ? 'builtins.builtin-knowledge-base.render.noScope'
              : 'builtins.builtin-knowledge-base.inspector.noResults',
          )}
        </ToolResultEmpty>
      </ToolResult>
    );

  return (
    <ToolResult>
      <ToolResultList>
        {hits.map(({ fileId, fileName, relevanceScore, topChunks }) => (
          <ToolResultRow
            description={topChunks?.[0]?.text}
            key={fileId}
            title={fileName}
            icon={
              <MaterialFileTypeIcon
                filename={fileName}
                size={ICON_SIZE.sm}
                type={'file'}
                variant={'raw'}
              />
            }
            meta={t('builtins.builtin-knowledge-base.render.relevance', {
              score: Math.round(relevanceScore * 100),
            })}
          />
        ))}
      </ToolResultList>
    </ToolResult>
  );
});

SearchKnowledgeBase.displayName = 'SearchKnowledgeBase';

export default SearchKnowledgeBase;
