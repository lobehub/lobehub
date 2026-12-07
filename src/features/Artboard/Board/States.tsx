import { Button, Center, Empty, Spin } from '@lobehub/ui';
import { FileX2Icon, LayoutDashboardIcon, RotateCcwIcon, TriangleAlertIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export const BoardEmpty = () => {
  const { t } = useTranslation('project');
  return (
    <Center height={'100%'} padding={24}>
      <Empty
        description={t('artboard.empty.desc')}
        icon={LayoutDashboardIcon}
        title={t('artboard.empty.title')}
      />
    </Center>
  );
};

export const BoardLoading = () => (
  <Center flex={1} height={'100%'}>
    <Spin />
  </Center>
);

export const BoardError = ({ onRetry }: { onRetry: () => void }) => {
  const { t } = useTranslation('project');
  return (
    <Center flex={1} height={'100%'} padding={24}>
      <Empty
        description={t('artboard.error.desc')}
        icon={TriangleAlertIcon}
        title={t('artboard.error.title')}
        action={
          <Button icon={RotateCcwIcon} onClick={onRetry}>
            {t('artboard.error.retry')}
          </Button>
        }
      />
    </Center>
  );
};

/** Where the reader goes from a board that is gone: back to the artboard list, or close the view. */
export interface BoardLeave {
  kind: 'backToList' | 'close';
  onLeave: () => void;
}

// A deleted board and one the reader may not see answer the same way, so a link can't probe.
export const BoardMissing = ({ leave }: { leave?: BoardLeave }) => {
  const { t } = useTranslation('project');
  return (
    <Center flex={1} height={'100%'} padding={24}>
      <Empty
        description={t('artboard.missing.desc')}
        icon={FileX2Icon}
        title={t('artboard.missing.title')}
        action={
          leave && (
            <Button onClick={leave.onLeave}>
              {t(
                leave.kind === 'backToList'
                  ? 'artboard.missing.backToList'
                  : 'artboard.missing.close',
              )}
            </Button>
          )
        }
      />
    </Center>
  );
};
