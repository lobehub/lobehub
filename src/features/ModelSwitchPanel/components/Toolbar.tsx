import { Flexbox, SearchBar, stopPropagation } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useDensityTokens, useInterfaceDensity } from '@/styles/density';

import { styles } from '../styles';

interface ToolbarProps {
  onSearchKeywordChange: (keyword: string) => void;
  searchKeyword: string;
}

export const Toolbar = memo<ToolbarProps>(({ searchKeyword, onSearchKeywordChange }) => {
  const { t } = useTranslation('components');
  const compact = useInterfaceDensity() === 'compact';
  const { toolbarHeight } = useDensityTokens();

  return (
    <Flexbox
      horizontal
      align="center"
      className={stylex.props(styles.toolbar).className}
      gap={4}
      height={toolbarHeight}
      paddingBlock={compact ? 4 : 8}
      paddingInline={8}
      width="100%"
    >
      <Flexbox flex={1} width="100%">
        <SearchBar
          allowClear
          placeholder={t('ModelSwitchPanel.searchPlaceholder')}
          size="small"
          style={{ width: '100%' }}
          styles={{ input: { width: '100%' } }}
          value={searchKeyword}
          variant="borderless"
          onChange={(e) => onSearchKeywordChange(e.target.value)}
          onKeyDown={stopPropagation}
        />
      </Flexbox>
    </Flexbox>
  );
});

Toolbar.displayName = 'Toolbar';
