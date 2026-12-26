import { Flexbox, SearchBar, Segmented } from '@lobehub/ui';
import { useLocalStorageState } from 'ahooks';
import { LayoutGridIcon, ListIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { isMobileSurface } from '@/utils/mobileSurface';

import type { SkillLayout } from './SkillTile';

const LAYOUT_KEY = 'LOBE_SKILL_LAYOUT';

/** Cards or rows, the same on every page of the area. */
export const useSkillLayout = () => {
  const [layout = 'grid', setLayout] = useLocalStorageState<SkillLayout>(LAYOUT_KEY, {
    defaultValue: 'grid',
    listenStorageChange: true,
  });
  return [layout === 'list' ? 'list' : 'grid', setLayout] as const;
};

interface ToolbarProps {
  /** The page's main button, at the very end. */
  action?: ReactNode;
  children?: ReactNode;
  keyword: string;
  layout: SkillLayout;
  onKeywordChange: (keyword: string) => void;
  onLayoutChange: (layout: SkillLayout) => void;
}

/** Search first, then what the page can do. */
const Toolbar = ({
  action,
  children,
  keyword,
  layout,
  onKeywordChange,
  onLayoutChange,
}: ToolbarProps) => {
  const { t } = useTranslation('setting');
  return (
    <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
      <SearchBar
        allowClear
        aria-label={t('skillCenter.search')}
        placeholder={t('skillCenter.search')}
        style={isMobileSurface() ? { width: '100%' } : { flex: '0 1 240px', minWidth: 140 }}
        value={keyword}
        onChange={(event) => onKeywordChange(event.target.value)}
      />
      <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
        {children}
        <Segmented
          value={layout}
          options={[
            { icon: LayoutGridIcon, title: t('skillCenter.layout.grid'), value: 'grid' },
            { icon: ListIcon, title: t('skillCenter.layout.list'), value: 'list' },
          ].map(({ icon: Icon, title, value }) => ({
            label: (
              <Flexbox
                align={'center'}
                aria-label={title}
                height={'100%'}
                justify={'center'}
                title={title}
              >
                <Icon size={ICON_SIZE.md} />
              </Flexbox>
            ),
            value,
          }))}
          onChange={(value) => onLayoutChange(value as SkillLayout)}
        />
        {action}
      </Flexbox>
    </Flexbox>
  );
};

Toolbar.displayName = 'SkillToolbar';

export default Toolbar;
