'use client';

import { ActionIcon, Checkbox, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { formatSize } from '@/utils/format';

import { ORPHANED_CATEGORY_ICONS } from './categoryMeta';
import type { OrphanedFile, OrphanedFileCategory } from './useOrphanedFiles';

const styles = stylex.create({
  date: {
    flex: 'none',
    fontVariantNumeric: 'tabular-nums',
    width: 92,
  },
  item: {
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    borderRadius: cssVar.borderRadius,
    paddingBlock: 6,
    paddingInline: 8,
  },
  name: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  section: {
    borderTopColor: cssVar.colorBorderSecondary,
    borderTopStyle: 'solid',
    borderTopWidth: 1,
    paddingBlock: 12,
  },
  size: {
    flex: 'none',
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'end',
    width: 88,
  },
});

interface CategorySectionProps {
  bytes: number;
  category: OrphanedFileCategory;
  defaultOpen?: boolean;
  items: OrphanedFile[];
  onToggle: (items: OrphanedFile[], selected: boolean) => void;
  selected: Set<string>;
}

/**
 * One reason files became unlinked: what that means, what it occupies, and
 * every file to tick one by one, or all at once from the section's own box.
 */
const CategorySection = memo<CategorySectionProps>(
  ({ bytes, category, defaultOpen, items, onToggle, selected }) => {
    const { t } = useTranslation('file');
    const [open, setOpen] = useState(!!defaultOpen);
    const selectedCount = items.filter((item) => selected.has(item.id)).length;
    const all = items.length > 0 && selectedCount === items.length;

    return (
      <Flexbox gap={8} {...stylex.props(styles.section)}>
        <Flexbox horizontal align={'center'} gap={10}>
          <Checkbox
            checked={all}
            indeterminate={selectedCount > 0 && !all}
            onChange={(checked) => onToggle(items, checked)}
          />
          <Icon icon={ORPHANED_CATEGORY_ICONS[category]} />
          <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
            <Text weight={500}>
              {t(`unlinked.category.${category}`)} · {items.length}
            </Text>
            <Text fontSize={12} type={'secondary'}>
              {t(`unlinked.categoryHint.${category}`)}
            </Text>
          </Flexbox>
          <Text {...stylex.props(styles.size)} weight={500}>
            {formatSize(bytes)}
          </Text>
          <ActionIcon
            icon={open ? ChevronDownIcon : ChevronRightIcon}
            size={'small'}
            title={t(open ? 'unlinked.collapse' : 'unlinked.expand')}
            onClick={() => setOpen(!open)}
          />
        </Flexbox>
        {open && (
          <Flexbox gap={2} style={{ paddingInlineStart: 26 }}>
            {items.map((item) => (
              <Flexbox
                horizontal
                align={'center'}
                gap={10}
                key={item.id}
                {...stylex.props(styles.item)}
              >
                <Checkbox
                  checked={selected.has(item.id)}
                  onChange={(next) => onToggle([item], next)}
                />
                <Text {...stylex.props(styles.name)} title={item.name}>
                  {item.name}
                </Text>
                <ActionIcon
                  icon={ExternalLinkIcon}
                  size={'small'}
                  title={t('unlinked.open')}
                  onClick={() => window.open(item.url, '_blank', 'noopener,noreferrer')}
                />
                <span style={{ flex: 1 }} />
                <Text {...stylex.props(styles.date)} fontSize={12} type={'secondary'}>
                  {dayjs(item.createdAt).format('YYYY-MM-DD')}
                </Text>
                <Text {...stylex.props(styles.size)} fontSize={12} type={'secondary'}>
                  {formatSize(item.size)}
                </Text>
              </Flexbox>
            ))}
          </Flexbox>
        )}
      </Flexbox>
    );
  },
);

CategorySection.displayName = 'UnlinkedFilesCategorySection';

export default CategorySection;
