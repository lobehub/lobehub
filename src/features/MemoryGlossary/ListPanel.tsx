import type { UserMemoryEntitySummary } from '@lobechat/types';
import { Button, Empty, Icon, SearchBar } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { BookTextIcon, PlusIcon, SearchXIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ENTITY_TYPE_LABEL_KEYS } from './constants';
import type { GlossaryFilterState } from './useGlossaryData';

const styles = stylex.create({
  root: {
    borderInlineEndColor: cssVar.colorBorderSecondary,
    borderInlineEndStyle: 'solid',
    borderInlineEndWidth: '1px',
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    height: '100%',
    width: '320px',
  },
  rootMobile: {
    borderInlineEndWidth: 0,
    width: '100%',
  },
  head: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    paddingBlockEnd: '12px',
    paddingBlockStart: '20px',
    paddingInline: '16px',
  },
  topRow: {
    alignItems: 'center',
    display: 'flex',
    gap: '8px',
    justifyContent: 'space-between',
  },
  heading: {
    alignItems: 'baseline',
    display: 'flex',
    gap: '8px',
  },
  title: {
    color: cssVar.colorText,
    fontSize: '16px',
    fontWeight: 600,
    marginBlock: 0,
    marginInline: 0,
  },
  count: {
    color: cssVar.colorTextTertiary,
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
  },
  segmented: {
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: cssVar.borderRadius,
    display: 'grid',
    gap: '4px',
    gridTemplateColumns: '1fr 1fr',
    paddingBlock: '4px',
    paddingInline: '4px',
  },
  segBtn: {
    backgroundColor: 'transparent',
    borderRadius: cssVar.borderRadiusSM,
    borderStyle: 'none',
    color: cssVar.colorTextSecondary,
    cursor: 'pointer',
    fontSize: '12px',
    fontWeight: 500,
    paddingBlock: '4px',
    paddingInline: '8px',
  },
  segBtnActive: {
    backgroundColor: cssVar.colorBgContainer,
    boxShadow: cssVar.boxShadowTertiary,
    color: cssVar.colorText,
    fontWeight: 600,
  },
  filters: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px',
  },
  filterBtn: {
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillTertiary,
    },
    borderRadius: cssVar.borderRadiusXS,
    borderStyle: 'none',
    color: cssVar.colorTextSecondary,
    cursor: 'pointer',
    fontSize: '12px',
    paddingBlock: '4px',
    paddingInline: '8px',
  },
  filterBtnActive: {
    backgroundColor: {
      'default': cssVar.colorFillSecondary,
      ':hover': cssVar.colorFillSecondary,
    },
    color: cssVar.colorText,
    fontWeight: 500,
  },
  scroll: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: '4px',
    overflowY: 'auto',
    paddingBlockEnd: '24px',
    paddingBlockStart: '8px',
    paddingInline: '8px',
  },
  row: {
    alignItems: 'flex-start',
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillTertiary,
    },
    borderRadius: cssVar.borderRadius,
    borderStyle: 'none',
    color: cssVar.colorText,
    cursor: 'pointer',
    display: 'flex',
    gap: '12px',
    paddingBlock: '12px',
    paddingInline: '12px',
    textAlign: 'start',
    width: '100%',
  },
  rowActive: {
    backgroundColor: {
      'default': cssVar.colorFillSecondary,
      ':hover': cssVar.colorFillSecondary,
    },
  },
  glyph: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillSecondary,
    borderRadius: cssVar.borderRadiusXS,
    color: cssVar.colorTextSecondary,
    display: 'inline-flex',
    flexShrink: 0,
    fontSize: '12px',
    fontWeight: 600,
    height: '24px',
    justifyContent: 'center',
    marginBlockStart: '2px',
    width: '24px',
  },
  rowBody: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: '4px',
    minWidth: 0,
  },
  rowTop: {
    alignItems: 'center',
    display: 'flex',
    gap: '8px',
    justifyContent: 'space-between',
  },
  rowName: {
    color: cssVar.colorText,
    flex: '1',
    fontSize: '14px',
    fontWeight: 600,
    lineHeight: '20px',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  rowMeta: {
    color: cssVar.colorTextTertiary,
    flexShrink: 0,
    fontSize: '12px',
  },
  aiBadge: {
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusXS,
    borderStyle: 'solid',
    borderWidth: '1px',
    color: cssVar.colorTextTertiary,
    flexShrink: 0,
    fontSize: '12px',
    paddingBlock: 0,
    paddingInline: '4px',
  },
  rowDef: {
    color: cssVar.colorTextSecondary,
    fontSize: '12px',
    lineHeight: '18px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  emptyWrap: {
    paddingBlock: '48px',
    paddingInline: '16px',
  },
});

interface ListPanelProps {
  filters: GlossaryFilterState;
  hasWorkspace: boolean;
  isMobile?: boolean;
  items: UserMemoryEntitySummary[];
  onChangeFilters: (patch: Partial<GlossaryFilterState>) => void;
  onCreateClick: () => void;
  onSelect: (id: string) => void;
  selectedId: string | null;
  total: number;
}

const ListPanel = ({
  filters,
  hasWorkspace,
  isMobile,
  items,
  onChangeFilters,
  onCreateClick,
  onSelect,
  selectedId,
  total,
}: ListPanelProps) => {
  const { t } = useTranslation('memory');
  const hasActiveFilter =
    Boolean(filters.query.trim()) || filters.aiGeneratedOnly || filters.publicOnly;

  return (
    <aside
      aria-label={t('glossary.list.title')}
      {...stylex.props(styles.root, isMobile && styles.rootMobile)}
    >
      <div {...stylex.props(styles.head)}>
        <div {...stylex.props(styles.topRow)}>
          <div {...stylex.props(styles.heading)}>
            <h1 {...stylex.props(styles.title)}>{t('glossary.list.title')}</h1>
            <span {...stylex.props(styles.count)}>{total}</span>
          </div>
          <Button
            icon={<Icon icon={PlusIcon} />}
            size={'small'}
            type={'primary'}
            onClick={onCreateClick}
          >
            {t('glossary.actions.create')}
          </Button>
        </div>

        <div role={'tablist'} {...stylex.props(styles.segmented)}>
          <button
            aria-selected={filters.glossaryOnly}
            role={'tab'}
            type={'button'}
            {...stylex.props(styles.segBtn, filters.glossaryOnly && styles.segBtnActive)}
            onClick={() => onChangeFilters({ glossaryOnly: true })}
          >
            {t('glossary.tabs.glossary')}
          </button>
          <button
            aria-selected={!filters.glossaryOnly}
            role={'tab'}
            type={'button'}
            {...stylex.props(styles.segBtn, !filters.glossaryOnly && styles.segBtnActive)}
            onClick={() => onChangeFilters({ glossaryOnly: false })}
          >
            {t('glossary.tabs.allEntities')}
          </button>
        </div>

        <SearchBar
          allowClear
          placeholder={t('glossary.list.searchPlaceholder')}
          value={filters.query}
          variant={'filled'}
          onInputChange={(value) => onChangeFilters({ query: value })}
        />

        <div {...stylex.props(styles.filters)}>
          <button
            type={'button'}
            {...stylex.props(
              styles.filterBtn,
              !filters.aiGeneratedOnly && !filters.publicOnly && styles.filterBtnActive,
            )}
            onClick={() => onChangeFilters({ aiGeneratedOnly: false, publicOnly: false })}
          >
            {t('glossary.filter.all')}
          </button>
          <button
            type={'button'}
            {...stylex.props(styles.filterBtn, filters.aiGeneratedOnly && styles.filterBtnActive)}
            onClick={() => onChangeFilters({ aiGeneratedOnly: !filters.aiGeneratedOnly })}
          >
            {t('glossary.filter.aiGenerated')}
          </button>
          {hasWorkspace && (
            <button
              type={'button'}
              {...stylex.props(styles.filterBtn, filters.publicOnly && styles.filterBtnActive)}
              onClick={() => onChangeFilters({ publicOnly: !filters.publicOnly })}
            >
              {t('glossary.filter.shared')}
            </button>
          )}
        </div>
      </div>

      <div {...stylex.props(styles.scroll)}>
        {items.length === 0 ? (
          <div {...stylex.props(styles.emptyWrap)}>
            {hasActiveFilter ? (
              <Empty
                description={t('glossary.list.noMatch')}
                icon={SearchXIcon}
                action={
                  <Button
                    onClick={() =>
                      onChangeFilters({ aiGeneratedOnly: false, publicOnly: false, query: '' })
                    }
                  >
                    {t('glossary.list.clearFilter')}
                  </Button>
                }
              />
            ) : (
              <Empty
                description={t('glossary.empty.desc')}
                icon={BookTextIcon}
                title={t('glossary.empty.title')}
                action={
                  <Button type={'primary'} onClick={onCreateClick}>
                    {t('glossary.actions.create')}
                  </Button>
                }
              />
            )}
          </div>
        ) : (
          items.map((item) => {
            const summary = item.glossary?.shortDefinition || item.description;
            const initial = item.name.trim().slice(0, 1).toUpperCase() || '?';
            return (
              <button
                aria-current={item.id === selectedId ? 'page' : undefined}
                key={item.id}
                type={'button'}
                {...stylex.props(styles.row, item.id === selectedId && styles.rowActive)}
                onClick={() => onSelect(item.id)}
              >
                <span aria-hidden {...stylex.props(styles.glyph)}>
                  {initial}
                </span>
                <span {...stylex.props(styles.rowBody)}>
                  <span {...stylex.props(styles.rowTop)}>
                    <span {...stylex.props(styles.rowName)}>{item.name}</span>
                    {item.aiGenerated ? (
                      <span {...stylex.props(styles.aiBadge)}>{t('glossary.badge.ai')}</span>
                    ) : (
                      <span {...stylex.props(styles.rowMeta)}>
                        {t(ENTITY_TYPE_LABEL_KEYS[item.type] as any)}
                      </span>
                    )}
                  </span>
                  {summary && <span {...stylex.props(styles.rowDef)}>{summary}</span>}
                </span>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
};

export default ListPanel;
