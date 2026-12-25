'use client';

import { Icon, Tag } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { FrameIcon, GlobeIcon, MessageSquareTextIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

import type { ArtboardListItem } from './types';

const styles = stylex.create({
  icon: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillTertiary,
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorTextSecondary,
    display: 'flex',
    flex: 'none',
    height: 36,
    justifyContent: 'center',
    width: 36,
  },
  main: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: 2,
    minWidth: 0,
  },
  meta: {
    alignItems: 'center',
    color: cssVar.colorTextTertiary,
    display: 'flex',
    flex: 'none',
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
    gap: 12,
  },
  metaItem: {
    alignItems: 'center',
    display: 'inline-flex',
    gap: 4,
  },
  row: {
    alignItems: 'center',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillQuaternary },
    borderRadius: cssVar.borderRadiusLG,
    borderWidth: 0,
    cursor: 'pointer',
    display: 'flex',
    gap: 12,
    paddingBlock: 10,
    paddingInline: 12,
    textAlign: 'start',
    width: '100%',
  },
  rowActive: {
    backgroundColor: { 'default': cssVar.colorFillTertiary, ':hover': cssVar.colorFillTertiary },
  },
  sub: {
    color: cssVar.colorTextTertiary,
    fontSize: 12,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  title: {
    color: cssVar.colorText,
    fontSize: 14,
    fontWeight: 500,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  titleLine: {
    alignItems: 'center',
    display: 'flex',
    gap: 8,
    minWidth: 0,
  },
});

interface ListRowProps {
  active: boolean;
  item: ArtboardListItem;
  onOpen: (id: string) => void;
  onSelect: (id: string) => void;
}

/** A board in the middle column; a click selects it, a double click opens it. */
const ListRow = memo<ListRowProps>(({ active, item, onOpen, onSelect }) => {
  const { t } = useTranslation('file');
  const { t: tProject } = useTranslation('project');
  const subtitle = [
    item.projectName ?? t('docs.artboards.filter.noProject'),
    item.taskIdentifier,
    item.description,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <button
      aria-current={active || undefined}
      type={'button'}
      {...stylex.props(styles.row, active && styles.rowActive)}
      onClick={() => onSelect(item.id)}
      onDoubleClick={() => onOpen(item.id)}
    >
      <span {...stylex.props(styles.icon)}>
        <Icon icon={FrameIcon} size={ICON_SIZE.lg} />
      </span>
      <span {...stylex.props(styles.main)}>
        <span {...stylex.props(styles.titleLine)}>
          <span {...stylex.props(styles.title)}>{item.title}</span>
          <Tag color={item.phase === 'finalized' ? 'success' : undefined} size={'small'}>
            {tProject(
              item.phase === 'finalized'
                ? 'artboard.header.phaseFinalized'
                : 'artboard.header.phaseDraft',
            )}
          </Tag>
          {item.publishedUrl && (
            <Icon
              color={cssVar.colorTextTertiary}
              icon={GlobeIcon}
              size={ICON_SIZE.xs}
              title={t('docs.artboards.visibility.shared')}
            />
          )}
        </span>
        <span {...stylex.props(styles.sub)}>{subtitle}</span>
      </span>
      <span {...stylex.props(styles.meta)}>
        {item.openCommentCount > 0 && (
          <span title={t('docs.artboards.detail.openComments')} {...stylex.props(styles.metaItem)}>
            <Icon icon={MessageSquareTextIcon} />
            {item.openCommentCount}
          </span>
        )}
        <span>{t('docs.artboards.pageCount', { count: item.pageCount })}</span>
        <span>{dayjs(item.updatedAt).fromNow()}</span>
      </span>
    </button>
  );
});

ListRow.displayName = 'ArtboardListRow';

export default ListRow;
