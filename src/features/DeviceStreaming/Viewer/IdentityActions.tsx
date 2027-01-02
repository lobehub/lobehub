import { Button, toast } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { electronStreamingService } from '@/services/electron/streaming';

export const IDENTITY_END_REASONS = new Set(['identity_changed']);

interface IdentityActionsProps {
  deviceId?: string;
  deviceName: string;
  /** Closes this view once the new one opened. */
  onClose: () => void;
}

/**
 * The streamed Mac signs with another key than the one this device remembers: connect again, and
 * trust the new key once both screens showed the same six digits.
 */
const IdentityActions = ({ deviceId, deviceName: name, onClose }: IdentityActionsProps) => {
  const { t } = useTranslation('device');
  if (!deviceId) return null;

  const retrust = async () => {
    try {
      await electronStreamingService.openStreamViewer({
        deviceId,
        deviceName: name,
        retrust: true,
      });
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <Button type={'primary'} onClick={() => void retrust()}>
      {t('streaming.identity.retrust')}
    </Button>
  );
};

export default IdentityActions;
