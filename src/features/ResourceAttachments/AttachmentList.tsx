'use client';

import { Button, Center, Flexbox, Skeleton, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { AttachmentCategory } from '@/database/repositories/fileAttachments';

import AttachmentRow from './AttachmentRow';
import {
  attachmentSelectors,
  loadMoreAttachments,
  useAttachmentStore,
  useFetchAttachments,
} from './store';

interface AttachmentListProps {
  category: AttachmentCategory;
  /** Show only the newest rows, for a 全部 section; omitted, every page can load. */
  limit?: number;
}

export const AttachmentRowsSkeleton = ({ rows = 3 }: { rows?: number }) => (
  <Flexbox gap={8}>
    {Array.from({ length: rows }, (_, index) => (
      <Skeleton height={52} key={index} width={'100%'} />
    ))}
  </Flexbox>
);

/** One category's files, newest first. */
const AttachmentList = memo<AttachmentListProps>(({ category, limit }) => {
  const { t } = useTranslation(['file', 'common']);
  const { error, revalidate } = useFetchAttachments(category);
  const data = useAttachmentStore(attachmentSelectors.list(category));

  if (!data) {
    return error ? (
      <Center gap={12} style={{ minHeight: 160 }}>
        <Text type={'secondary'}>{t('attachments.loadFailed')}</Text>
        <Button onClick={() => void revalidate()}>{t('retry', { ns: 'common' })}</Button>
      </Center>
    ) : (
      <AttachmentRowsSkeleton rows={limit ?? 6} />
    );
  }

  if (data.items.length === 0) {
    return (
      <Center style={{ minHeight: 160 }}>
        <Text type={'secondary'}>{t('attachments.empty')}</Text>
      </Center>
    );
  }

  const items = limit ? data.items.slice(0, limit) : data.items;

  return (
    <Flexbox gap={2}>
      {items.map((item) => (
        <AttachmentRow item={item} key={item.id} />
      ))}
      {!limit && data.hasMore && (
        <Center paddingBlock={12}>
          <Button loading={data.isLoadingMore} onClick={() => void loadMoreAttachments(category)}>
            {t('attachments.loadMore')}
          </Button>
        </Center>
      )}
    </Flexbox>
  );
});

AttachmentList.displayName = 'AttachmentList';

export default AttachmentList;
