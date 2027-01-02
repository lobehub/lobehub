import { Alert, Button, Flexbox } from '@lobehub/ui';
import { Server } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStreamingService } from '@/services/electron/streaming';

interface LocalNetworkDeniedProps {
  onRetry: () => void;
}

/**
 * macOS keeps LobeHub off the network the server is on. It asks only once, so after a refusal
 * (or a prompt that went unseen) the setting is the only way back; a LobeHub that was already
 * running when access was granted can stay blocked until it restarts.
 */
const LocalNetworkDenied = memo<LocalNetworkDeniedProps>(({ onRetry }) => {
  const { t } = useTranslation('desktop-onboarding');

  return (
    <Flexbox gap={16} style={{ width: '100%' }}>
      <Alert
        description={t('screen5.errors.localNetworkDenied.desc')}
        title={t('screen5.errors.localNetworkDenied.title')}
        type={'secondary'}
      />
      <Button
        variant={'primary'}
        onClick={() => void electronStreamingService.openLocalNetworkSettings()}
      >
        {t('screen5.localNetwork.openSettings')}
      </Button>
      <Flexbox horizontal gap={8} justify={'center'}>
        <Button icon={Server} variant={'ghost'} onClick={onRetry}>
          {t('screen5.actions.tryAgain')}
        </Button>
        <Button variant={'ghost'} onClick={() => void electronStreamingService.restartApp()}>
          {t('screen5.localNetwork.restart')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
});

LocalNetworkDenied.displayName = 'LocalNetworkDenied';

export default LocalNetworkDenied;
