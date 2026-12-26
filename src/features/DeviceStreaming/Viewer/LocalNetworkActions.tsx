import { Button, confirmModal, toast } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { deviceService } from '@/services/device';
import { electronStreamingService } from '@/services/electron/streaming';

export const LOCAL_NETWORK_END_REASONS = new Set([
  'local_network_denied',
  'peer_local_network_denied',
]);

interface LocalNetworkActionsProps {
  deviceId?: string;
  deviceName: string;
  reason: string;
}

const LocalNetworkActions = ({ deviceId, deviceName: name, reason }: LocalNetworkActionsProps) => {
  const { t } = useTranslation('device');

  if (reason === 'local_network_denied') {
    const restart = () =>
      confirmModal({
        content: t('streaming.localNetwork.restartConfirm.content'),
        okText: t('streaming.localNetwork.restartConfirm.ok'),
        onOk: () => electronStreamingService.restartApp(),
        title: t('streaming.localNetwork.restartConfirm.title'),
      });
    return (
      <>
        <Button type={'primary'} onClick={restart}>
          {t('streaming.localNetwork.restart')}
        </Button>
        <Button onClick={() => void electronStreamingService.openLocalNetworkSettings()}>
          {t('streaming.localNetwork.openSettings')}
        </Button>
      </>
    );
  }

  if (!deviceId) return null;

  const restartPeer = async () => {
    try {
      const result = await deviceService.restartApp({ deviceId });
      if (result.status === 'ok')
        toast.success(t('streaming.localNetwork.restartPeerSent', { name }));
      else if (result.status === 'unsupported')
        toast.info(t('streaming.localNetwork.restartPeerUnsupported', { name }));
      else
        toast.error(
          t('streaming.localNetwork.restartPeerFailed', { message: result.message, name }),
        );
    } catch (error) {
      toast.error(
        t('streaming.localNetwork.restartPeerFailed', {
          message: error instanceof Error ? error.message : String(error),
          name,
        }),
      );
    }
  };

  return (
    <Button
      type={'primary'}
      onClick={() =>
        confirmModal({
          content: t('streaming.localNetwork.restartPeerConfirm.content', { name }),
          okText: t('streaming.localNetwork.restartConfirm.ok'),
          onOk: restartPeer,
          title: t('streaming.localNetwork.restartPeerConfirm.title', { name }),
        })
      }
    >
      {t('streaming.localNetwork.restartPeer', { name })}
    </Button>
  );
};

export default LocalNetworkActions;
