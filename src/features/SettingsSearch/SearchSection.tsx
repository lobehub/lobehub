'use client';

import { Flexbox, SearchBar } from '@lobehub/ui';
import { memo, type PropsWithChildren, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useNavItemMetrics } from '@/features/NavPanel/density';

import SearchResults from './SearchResults';
import { useImeAwareQuery } from './useImeAwareQuery';
import { type SettingsSearchScope, useSettingsSearch } from './useSettingsSearch';

// SearchBar's prefix: a 14px search icon with a 4px trailing margin.
const SEARCH_ICON_SIZE = 14;
const SEARCH_ICON_MARGIN_END = 4;
// The bar is inset this much further than the nav rows below it.
const BAR_INSET = 4;

/**
 * Self-contained settings-search unit: owns the query state, renders the
 * search bar, and swaps `children` (the category list) for live results while
 * a query is present. Living here (not in the route layout) also means the
 * search index — and the lazy pinyin dict — starts warming up as soon as the
 * sidebar mounts, well before the first keystroke.
 */
const SearchSection = memo<PropsWithChildren<{ scope: SettingsSearchScope }>>(
  ({ children, scope }) => {
    const { t } = useTranslation('setting');
    const { inputProps, query } = useImeAwareQuery();
    const { isIndexing, results } = useSettingsSearch(query, scope);

    const { gap, iconBox, paddingInline } = useNavItemMetrics();

    const showResults = !!query.trim();

    // Line the search icon up with the nav row icons (centered in their
    // `iconBox`) and the placeholder with the row titles, at either density.
    const inputStyle = useMemo(() => {
      const iconCenter = paddingInline + iconBox / 2 - BAR_INSET;
      const paddingInlineStart = iconCenter - SEARCH_ICON_SIZE / 2;
      const titleStart = paddingInline + iconBox + gap - BAR_INSET;
      return {
        gap: titleStart - paddingInlineStart - SEARCH_ICON_SIZE - SEARCH_ICON_MARGIN_END,
        paddingInlineStart,
      };
    }, [gap, iconBox, paddingInline]);

    return (
      <>
        {/* The 5px below the bar, plus the sidebar's 4px gap, matches the 9px
            between two category groups (the 8px accordion gap plus 1px panel
            padding), so the first group title does not sit tight under the bar. */}
        <Flexbox paddingBlock={'0 5px'} paddingInline={BAR_INSET}>
          <SearchBar
            allowClear
            placeholder={t('settingsSearch.placeholder')}
            styles={{ input: inputStyle }}
            variant={'filled'}
            {...inputProps}
          />
        </Flexbox>
        {showResults ? (
          <SearchResults isIndexing={isIndexing} query={query} results={results} />
        ) : (
          children
        )}
      </>
    );
  },
);

SearchSection.displayName = 'SettingsSearchSection';

export default SearchSection;
