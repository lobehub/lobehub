'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowUpRightIcon,
  BookOpenIcon,
  BotIcon,
  FileTextIcon,
  HashIcon,
  MessageSquareIcon,
  MicIcon,
  SparklesIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { FileUsage, FileUsageKind } from '@/database/repositories/fileUsage';

import { fileUsageMeta } from './usageMeta';

const KIND_ICONS: Record<FileUsageKind, LucideIcon> = {
  agent: BotIcon,
  agentDocument: BotIcon,
  channel: HashIcon,
  document: FileTextIcon,
  generation: SparklesIcon,
  knowledgeBase: BookOpenIcon,
  meeting: MicIcon,
  topic: MessageSquareIcon,
};

const styles = stylex.create({
  row: {
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: '1px',
    padding: '8px',
  },
  arrow: { color: cssVar.colorTextTertiary, display: 'flex', flex: 'none' },
  body: { flex: '1', minWidth: 0 },
  meta: {
    color: cssVar.colorTextTertiary,
    fontSize: '12px',
    lineHeight: '20px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  title: {
    color: cssVar.colorText,
    fontSize: '14px',
    lineHeight: '22px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  rowLinked: {
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
    cursor: 'pointer',
  },
  tile: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillSecondary,
    borderRadius: cssVar.borderRadiusSM,
    color: cssVar.colorTextSecondary,
    display: 'grid',
    flex: 'none',
    height: '28px',
    width: '28px',
    justifyItems: 'center',
  },
});

interface FileUsageRowProps {
  /** Shows the "opens elsewhere" affordance; the caller supplies the link around the row. */
  linked?: boolean;
  usage: FileUsage;
  /**
   * `delete` describes what removing the file does to the place instead of when
   * it was used there, for the confirmation before a delete.
   */
  variant?: 'delete' | 'detail';
}

/**
 * One place a file is used in: what it is, and who used the file there and
 * when. Router-free, so it also renders inside an imperative confirmation dialog.
 */
const FileUsageRow = ({ linked, usage, variant = 'detail' }: FileUsageRowProps) => {
  const { i18n, t } = useTranslation('file');

  const place = t(`detail.usage.place.${usage.kind}`, {
    title: usage.title || t('detail.usage.untitled'),
  });
  const metaLine = fileUsageMeta(usage, { locale: i18n.language, t, variant });

  return (
    <Flexbox
      horizontal
      align={'center'}
      gap={10}
      {...stylex.props(styles.row, linked && styles.rowLinked)}
    >
      <span {...stylex.props(styles.tile)}>
        <Icon icon={KIND_ICONS[usage.kind]} size={ICON_SIZE.sm} />
      </span>
      <div {...stylex.props(styles.body)}>
        <div {...stylex.props(styles.title)} title={place}>
          {place}
        </div>
        {metaLine && (
          <div {...stylex.props(styles.meta)} title={metaLine}>
            {metaLine}
          </div>
        )}
      </div>
      {linked && (
        <span {...stylex.props(styles.arrow)}>
          <Icon icon={ArrowUpRightIcon} size={ICON_SIZE.sm} />
        </span>
      )}
    </Flexbox>
  );
};

export default FileUsageRow;
