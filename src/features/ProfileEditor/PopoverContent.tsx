import { type ItemType } from '@lobehub/ui';
import { Flexbox, Icon, SearchBar, stopPropagation } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronRight, ExternalLink, Settings, UserRoundPlus } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { ScrollSignalProvider } from '@/features/ChatInput/ActionBar/Tools/ScrollSignalContext';
import ToolsList, { toolsListStyles } from '@/features/ChatInput/ActionBar/Tools/ToolsList';
import { MARKETPLACE_INSTALLED_CONNECTORS_PATH } from '@/features/Marketplace/paths';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import Empty from './Empty';

const filterItems = (items: ItemType[], keyword: string): ItemType[] => {
  const lower = keyword.toLowerCase();

  return items
    .map((item) => {
      if (!item) return null;

      if (item.type === 'group' && 'children' in item && item.children) {
        const filtered = item.children.filter((child) => {
          if (!child) return false;
          const key = String(child.key || '').toLowerCase();
          return (
            key.includes(lower) ||
            ('searchText' in child && String(child.searchText).toLowerCase().includes(lower))
          );
        });
        if (filtered.length === 0) return null;
        return { ...item, children: filtered };
      }

      if (item.type === 'divider') return item;

      const key = String('key' in item ? item.key : '').toLowerCase();
      return key.includes(lower) ? item : null;
    })
    .filter(Boolean) as ItemType[];
};

const styles = stylex.create({
  footer: {
    padding: '4px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  header: {
    paddingBlock: densityTokens['--lobe-density-space-sm'],
    paddingInline: '8px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorFill,
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
  scroller: {
    overflowX: 'hidden',
    overflowY: 'auto',
  },
  trailingIcon: {
    opacity: 0.5,
  },
});

interface PopoverContentProps {
  items: ItemType[];
  onClose?: () => void;
  /** Connects an app for this agent alone, with an account the library does not hold. */
  onConnectForAgent?: () => void;
  toolsOnly?: boolean;
}

const PopoverContent = memo<PopoverContentProps>((props) => {
  const { items, onClose, onConnectForAgent, toolsOnly } = props;
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  const [searchKeyword, setSearchKeyword] = useState('');

  const filteredItems = useMemo(
    () => (searchKeyword ? filterItems(items, searchKeyword) : items),
    [items, searchKeyword],
  );

  const isEmpty = filteredItems.length === 0;

  return (
    <Flexbox style={{ maxHeight: 500, width: '100%' }}>
      <div {...stylex.props(styles.header)} onClick={stopPropagation}>
        <SearchBar
          allowClear
          placeholder={t(toolsOnly ? 'tools.picker.search' : 'tools.search')}
          size="small"
          style={{ flex: 1 }}
          value={searchKeyword}
          variant="borderless"
          onChange={(e) => setSearchKeyword(e.target.value)}
          onKeyDown={stopPropagation}
        />
      </div>
      <ScrollSignalProvider {...sx(styles.scroller, { flex: 1 })}>
        {isEmpty ? <Empty /> : <ToolsList items={filteredItems} />}
      </ScrollSignalProvider>
      <div {...stylex.props(styles.footer)}>
        {onConnectForAgent ? (
          <div
            className={toolsListStyles.item}
            role="button"
            tabIndex={0}
            onClick={onConnectForAgent}
          >
            <div className={toolsListStyles.itemIcon}>
              <Icon icon={UserRoundPlus} size={ICON_SIZE.xl} />
            </div>
            <div className={toolsListStyles.itemContent}>
              {t('settingAgent.tools.connection.connectForAgent')}
            </div>
            <Icon
              className={stylex.props(styles.trailingIcon).className}
              icon={ChevronRight}
              size={ICON_SIZE.md}
            />
          </div>
        ) : null}
        <div
          className={toolsListStyles.item}
          role="button"
          tabIndex={0}
          onClick={() => {
            onClose?.();
            navigate(MARKETPLACE_INSTALLED_CONNECTORS_PATH);
          }}
        >
          <div className={toolsListStyles.itemIcon}>
            <Icon icon={Settings} size={ICON_SIZE.xl} />
          </div>
          <div className={toolsListStyles.itemContent}>
            {t(toolsOnly ? 'tools.picker.management' : 'tools.plugins.management')}
          </div>
          <Icon
            className={stylex.props(styles.trailingIcon).className}
            icon={ExternalLink}
            size={ICON_SIZE.md}
          />
        </div>
      </div>
    </Flexbox>
  );
});

PopoverContent.displayName = 'PopoverContent';

export default PopoverContent;
