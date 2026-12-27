import {
  ToolResult,
  ToolResultEmpty,
  ToolResultList,
  ToolResultLoadingRows,
  ToolResultSection,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps, SearchQuery, UniformSearchResponse } from '@lobechat/types';
import { ActionIcon, Flexbox, TooltipGroup } from '@lobehub/ui';
import { uniq } from 'es-toolkit/compat';
import { PanelRightOpen, PencilLine, XIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import { chatToolSelectors } from '@/store/chat/selectors';

import { WebBrowsingManifest } from '../../../manifest';
import { EngineAvatarGroup } from '../../components/EngineAvatar';
import SearchBar from '../../components/SearchBar';
import ResultRow from './ResultRow';

/**
 * What a search found. The title row carries the query and the count, so this
 * opens on the engines that answered and the pages, one line each.
 */
const Search = memo<BuiltinRenderProps<SearchQuery, UniformSearchResponse>>(
  ({ messageId, args, pluginState }) => {
    const { t } = useTranslation(['tool', 'common']);
    const [editing, setEditing] = useState(false);
    const searching = useChatStore(chatToolSelectors.isSearXNGSearching(messageId));
    const openToolUI = useChatStore((s) => s.openToolUI);

    const results = pluginState?.results || [];
    const answered = uniq(results.flatMap((result) => result.engines));
    const engines = answered.length > 0 ? answered : args?.searchEngines || [];
    const canEditQuery = !args?.image;

    return (
      <ToolResult>
        {canEditQuery && editing ? (
          <ToolResultSection maxHeight={false}>
            <Flexbox gap={8}>
              <SearchBar
                defaultCategories={args?.searchCategories}
                defaultEngines={engines}
                defaultQuery={args?.query ?? ''}
                defaultTimeRange={args?.searchTimeRange}
                filterVariant={'borderless'}
                messageId={messageId}
                searchAddon={
                  <ActionIcon
                    icon={XIcon}
                    title={t('cancel', { ns: 'common' })}
                    onClick={() => setEditing(false)}
                  />
                }
                onSearch={() => setEditing(false)}
              />
            </Flexbox>
          </ToolResultSection>
        ) : (
          <ToolResultSection maxHeight={false}>
            <Flexbox horizontal align={'center'} justify={'space-between'}>
              <EngineAvatarGroup engines={engines} />
              <TooltipGroup>
                <Flexbox horizontal gap={2}>
                  {canEditQuery && (
                    <ActionIcon
                      icon={PencilLine}
                      size={'small'}
                      title={t('search.editQuery')}
                      onClick={() => setEditing(true)}
                    />
                  )}
                  {results.length > 0 && (
                    <ActionIcon
                      icon={PanelRightOpen}
                      size={'small'}
                      title={t('search.openDetails')}
                      onClick={() => openToolUI(messageId, WebBrowsingManifest.identifier)}
                    />
                  )}
                </Flexbox>
              </TooltipGroup>
            </Flexbox>
          </ToolResultSection>
        )}
        {searching || !pluginState ? (
          <ToolResultLoadingRows rows={5} />
        ) : results.length === 0 ? (
          <ToolResultEmpty>{t('search.emptyResult')}</ToolResultEmpty>
        ) : (
          <ToolResultList>
            {results.map(({ category, imageAlt, imgSrc, thumbnail, title, url }, index) => (
              <ResultRow
                category={category}
                imageAlt={imageAlt}
                imgSrc={imgSrc}
                key={`${index}_${url}`}
                thumbnail={thumbnail}
                title={title}
                url={url}
              />
            ))}
          </ToolResultList>
        )}
      </ToolResult>
    );
  },
);

Search.displayName = 'WebSearchRender';

export default Search;
