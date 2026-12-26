'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps, SearchQuery, UniformSearchResponse } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

export const SearchInspector = memo<BuiltinInspectorProps<SearchQuery, UniformSearchResponse>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');

    const effectiveArgs = args || partialArgs;
    const query = effectiveArgs?.query || '';
    const isImageToImage = Boolean(effectiveArgs?.image);
    const isTextToImage =
      !isImageToImage && (effectiveArgs?.searchCategories?.includes('images') ?? false);
    const title = isImageToImage
      ? t('builtins.lobe-web-browsing.search.imageToImage')
      : isTextToImage
        ? t('builtins.lobe-web-browsing.search.textToImage')
        : t('builtins.lobe-web-browsing.apiName.search');
    const subject =
      query || (isImageToImage ? t('builtins.lobe-web-browsing.search.byReferenceImage') : '');
    // The read path drops the hit list and pins its size as `resultCount`; the
    // array is only here for a payload stored before that.
    const resultCount = pluginState?.resultCount ?? pluginState?.results?.length ?? 0;
    const hasSettled = !!pluginState?.results || typeof pluginState?.resultCount === 'number';

    const active = isArgumentsStreaming || isLoading;

    return (
      <InspectorRow
        active={active}
        subject={subject}
        title={title}
        meta={
          !active &&
          hasSettled &&
          (resultCount > 0
            ? t('builtins.inspector.results', { count: resultCount })
            : t('builtins.lobe-web-browsing.inspector.noResults'))
        }
      />
    );
  },
);

SearchInspector.displayName = 'SearchInspector';

export default SearchInspector;
