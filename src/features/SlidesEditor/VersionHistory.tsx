import { Button, confirmModal, Flexbox, Skeleton, Tag, Text, toast } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { useActivityTime } from '@/hooks/useActivityTime';
import type { SlidesVersion } from '@/services/slides';

import { deckVersionsReplica } from './replica';

interface VersionRowProps {
  canEdit: boolean;
  onRestore: (version: number) => void;
  version: SlidesVersion;
}

const VersionRow = ({ canEdit, onRestore, version }: VersionRowProps) => {
  const { t } = useTranslation('slides');
  const { text, title } = useActivityTime(version.createdAt);

  return (
    <Flexbox horizontal align={'center'} gap={8} paddingBlock={8}>
      <Flexbox flex={1} gap={2}>
        <Text weight={500}>{t('history.version', { version: version.version })}</Text>
        <Text fontSize={12} type={'secondary'}>
          {t(version.byAgent ? 'history.byAgent' : 'history.byYou')}
          {' · '}
          <time title={title}>{text}</time>
        </Text>
      </Flexbox>
      {version.current ? (
        <Tag size={'small'}>{t('history.current')}</Tag>
      ) : (
        canEdit && (
          <Button size={'small'} onClick={() => onRestore(version.version)}>
            {t('history.restore')}
          </Button>
        )
      )}
    </Flexbox>
  );
};

interface VersionHistoryProps {
  canEdit: boolean;
  fileId: string;
  /** Resolves once the restored version is the current one. */
  onRestore: (version: number) => Promise<void>;
}

const VersionHistory = ({ canEdit, fileId, onRestore }: VersionHistoryProps) => {
  const { t } = useTranslation(['slides', 'common']);
  const { data, error, revalidate } = deckVersionsReplica.useReplica(fileId, {
    revalidateOnMount: true,
  });

  if (error && !data) {
    return <AsyncError error={error} variant={'block'} onRetry={() => void revalidate()} />;
  }
  if (!data) {
    return (
      <Flexbox gap={8}>
        {[0, 1, 2].map((row) => (
          <Skeleton height={44} key={row} />
        ))}
      </Flexbox>
    );
  }

  const restore = (version: number) =>
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: t('history.restoreConfirm.desc', { version }),
      okText: t('history.restore'),
      onOk: async () => {
        try {
          await onRestore(version);
          toast.success(t('history.restored', { version }));
        } catch (cause) {
          console.error('[slides] restore failed:', cause);
          toast.error(t('review.failed'));
        }
      },
      title: t('history.restoreConfirm.title', { version }),
    });

  return (
    <Flexbox>
      {[...data]
        .sort((a, b) => b.version - a.version)
        .map((version) => (
          <VersionRow
            canEdit={canEdit}
            key={version.version}
            version={version}
            onRestore={restore}
          />
        ))}
    </Flexbox>
  );
};

export default VersionHistory;
