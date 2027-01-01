'use client';

import { Button, Center, Flexbox, Icon, Segmented, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { LucideIcon } from 'lucide-react';
import {
  ChevronRightIcon,
  FileTextIcon,
  HashIcon,
  MessageSquareIcon,
  PackageIcon,
  SparklesIcon,
  UserCircleIcon,
} from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import NavHeader from '@/features/NavHeader';
import { attachmentsPath } from '@/features/ResourceHome/paths';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { formatSize } from '@/utils/format';

import AttachmentList, { AttachmentRowsSkeleton } from './AttachmentList';
import { attachmentSelectors, useAttachmentStore, useFetchAttachmentCounts } from './store';
import {
  ATTACHMENT_TABS,
  type AttachmentSectionCategory,
  attachmentSections,
  type AttachmentTab,
} from './tabs';

/** Rows a 全部 section shows before 查看全部. */
const SECTION_ROWS = 3;

const CATEGORY_ICONS: Record<AttachmentSectionCategory, LucideIcon> = {
  avatar: UserCircleIcon,
  channel: HashIcon,
  chat: MessageSquareIcon,
  document: FileTextIcon,
  generation: SparklesIcon,
  other: PackageIcon,
};

const styles = stylex.create({
  body: {
    marginInline: 'auto',
    maxWidth: 1040,
    paddingBlock: 24,
    paddingInline: 24,
    width: '100%',
  },
  section: {
    borderBottomColor: cssVar.colorBorderSecondary,
    borderBottomStyle: 'solid',
    borderBottomWidth: 1,
    paddingBlock: 16,
  },
});

interface SectionProps {
  category: AttachmentSectionCategory;
  count: number;
  size: number;
}

/**
 * One category under 全部: its newest files, and a way to its tab. `other`
 * has no tab, so its section lists every file instead.
 */
const AttachmentSection = memo<SectionProps>(({ category, count, size }) => {
  const { t } = useTranslation('file');
  const navigate = useWorkspaceAwareNavigate();
  const hasTab = category !== 'other';

  return (
    <Flexbox gap={8} {...stylex.props(styles.section)}>
      <Flexbox horizontal align={'center'} gap={8}>
        <Icon icon={CATEGORY_ICONS[category]} />
        <Text weight={600}>{t(`attachments.category.${category}`)}</Text>
        <Text fontSize={12} type={'secondary'}>
          {t('attachments.sectionMeta', { count, size: formatSize(size) })}
        </Text>
        <span style={{ flex: 1 }} />
        {hasTab && count > SECTION_ROWS && (
          <Button
            icon={<Icon icon={ChevronRightIcon} />}
            iconPosition={'end'}
            size={'small'}
            variant={'text'}
            onClick={() => navigate(attachmentsPath(category))}
          >
            {t('attachments.viewAll')}
          </Button>
        )}
      </Flexbox>
      <AttachmentList category={category} limit={hasTab ? SECTION_ROWS : undefined} />
    </Flexbox>
  );
});

AttachmentSection.displayName = 'AttachmentSection';

/**
 * 附件与生成: the caller's files that belong to a chat, a Channel, a page, an
 * avatar or a generation instead of to their Drive. 全部 groups them by
 * category; each tab is that category's full list.
 */
const ResourceAttachments = memo<{ tab: AttachmentTab }>(({ tab }) => {
  const { t } = useTranslation('file');
  const navigate = useWorkspaceAwareNavigate();
  useFetchAttachmentCounts();
  const counts = useAttachmentStore(attachmentSelectors.counts);

  const options = useMemo(
    () =>
      ATTACHMENT_TABS.map((value) => {
        const label = t(`attachments.category.${value}`);
        const count = counts?.[value].count;
        return { label: count ? `${label} ${count}` : label, value };
      }),
    [counts, t],
  );

  const sections = counts ? attachmentSections(counts) : undefined;

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader />
      <Flexbox flex={1} style={{ overflowY: 'auto' }}>
        <Flexbox gap={16} {...stylex.props(styles.body)}>
          <Flexbox gap={4}>
            <Text as={'h2'} fontSize={18} style={{ margin: 0 }} weight={600}>
              {t('docs.section.attachments')}
            </Text>
            <Text type={'secondary'}>{t('attachments.description')}</Text>
          </Flexbox>
          <Flexbox horizontal>
            <Segmented
              options={options}
              size={'small'}
              value={tab}
              onChange={(value) =>
                navigate(attachmentsPath(value as AttachmentTab), { replace: true })
              }
            />
          </Flexbox>
          {tab !== 'all' ? (
            <AttachmentList category={tab} />
          ) : !sections ? (
            <AttachmentRowsSkeleton rows={6} />
          ) : sections.length === 0 ? (
            <Center style={{ minHeight: 240 }}>
              <Text type={'secondary'}>{t('attachments.empty')}</Text>
            </Center>
          ) : (
            <Flexbox>
              {sections.map((category) => (
                <AttachmentSection
                  category={category}
                  count={counts![category].count}
                  key={category}
                  size={counts![category].size}
                />
              ))}
            </Flexbox>
          )}
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
});

ResourceAttachments.displayName = 'ResourceAttachments';

export default ResourceAttachments;
