'use client';

import { ActionIcon, Descriptions, Divider, Flexbox, Icon, Tag } from '@lobehub/ui';
import dayjs from 'dayjs';
import { BoltIcon, DownloadIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { getEmptyChunkState } from '@/components/FileParsingStatus/chunkResult';
import FileSourceValue from '@/features/ResourceAttachments/FileSourceValue';
import { type FileListItem } from '@/types/files';
import { downloadFile } from '@/utils/client/downloadFile';
import { formatSize } from '@/utils/format';

interface FileDetailProps extends FileListItem {
  showDownloadButton?: boolean;
  showTitle?: boolean;
}

const FileDetail = memo<FileDetailProps>((props) => {
  const {
    fileId,
    id,
    name,
    ownerType,
    userId,
    embeddingStatus,
    size,
    createdAt,
    updatedAt,
    chunkCount,
    chunkingError,
    chunkingStatus,
    url,
    showDownloadButton = true,
    showTitle = true,
  } = props || {};
  const { t } = useTranslation('file');

  if (!props) return null;

  const items = [
    { children: name, key: 'name', label: t('detail.basic.filename') },
    { children: formatSize(size), key: 'size', label: t('detail.basic.size') },
    {
      children: name.split('.').pop()?.toUpperCase(),
      key: 'type',
      label: t('detail.basic.type'),
    },
    {
      children: <FileSourceValue fileId={fileId ?? id} ownerType={ownerType} userId={userId} />,
      key: 'source',
      label: t('detail.basic.source'),
    },

    {
      children: dayjs(createdAt).format('YYYY-MM-DD HH:mm'),
      key: 'createdAt',
      label: t('detail.basic.createdAt'),
    },
    {
      children: dayjs(updatedAt).format('YYYY-MM-DD HH:mm'),
      key: 'updatedAt',
      label: t('detail.basic.updatedAt'),
    },
  ];

  // Pull a tag left by its inline padding (8 at the default size) so its text lines up with the plain values.
  const alignTag = { marginInlineStart: -8 };

  const dataItems = [
    {
      children: chunkCount ? (
        <Tag icon={<Icon icon={BoltIcon} />} style={alignTag} variant={'filled'}>
          {' '}
          {chunkCount}
        </Tag>
      ) : (
        // Never parsed and parsed-into-zero read differently (#18051).
        t(`detail.data.${getEmptyChunkState({ chunkCount, chunkingError, chunkingStatus })}`)
      ),
      key: 'chunkCount',
      label: t('detail.data.chunkCount'),
    },
    {
      children: (
        <Tag color={embeddingStatus || 'default'} style={alignTag} variant={'filled'}>
          {t(`detail.data.embedding.${embeddingStatus || 'default'}`)}
        </Tag>
      ),
      key: 'embeddingStatus',
      label: t('detail.data.embeddingStatus'),
    },
  ];

  return (
    <Flexbox>
      <Descriptions
        colon={false}
        column={1}
        items={items}
        styles={{ label: { width: 120 } }}
        title={showTitle ? t('detail.basic.title') : undefined}
        extra={
          showDownloadButton && url ? (
            <ActionIcon
              icon={DownloadIcon}
              title={t('download', { ns: 'common' })}
              onClick={() => {
                downloadFile(url, name);
              }}
            />
          ) : undefined
        }
      />
      <Divider style={{ marginBlock: 24 }} />
      <Descriptions colon={false} column={1} items={dataItems} styles={{ label: { width: 120 } }} />
    </Flexbox>
  );
});

export default FileDetail;
