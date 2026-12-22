'use client';

import { cssVar, Flexbox, Skeleton, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { useClientDataSWR } from '@/libs/swr';
import { fileService } from '@/services/file';

import FileUsageList from './FileUsageList';

export const fileUsagesSWRKey = (fileId: string) => ['file.usages', fileId] as const;

/** "Used in": the places that use a file, for deciding whether it is still needed. */
const FileUsageSection = ({ fileId }: { fileId: string }) => {
  const { t } = useTranslation('file');
  const { data, error, isLoading } = useClientDataSWR(fileUsagesSWRKey(fileId), () =>
    fileService.getFileUsages(fileId),
  );

  const total = data ? data.items.length + data.hiddenCount : undefined;

  return (
    <Flexbox gap={8}>
      <Text strong fontSize={14}>
        {data?.items.length
          ? t('detail.usage.titleWithCount', { count: data.items.length })
          : t('detail.usage.title')}
      </Text>
      {isLoading ? (
        <Flexbox gap={8}>
          <Skeleton height={52} width={'100%'} />
          <Skeleton height={52} width={'100%'} />
        </Flexbox>
      ) : error || !data ? (
        <Text color={cssVar.colorTextSecondary}>{t('detail.usage.loadFailed')}</Text>
      ) : total === 0 ? (
        <Text color={cssVar.colorTextSecondary}>{t('detail.usage.empty')}</Text>
      ) : (
        <>
          <FileUsageList usages={data.items} />
          {data.hiddenCount > 0 && (
            <Text color={cssVar.colorTextTertiary} fontSize={12} style={{ paddingInline: 4 }}>
              {t('detail.usage.hidden', { count: data.hiddenCount })}
            </Text>
          )}
        </>
      )}
    </Flexbox>
  );
};

export default FileUsageSection;
