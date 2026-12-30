'use client';

import { Button, confirmModal, Icon, toast } from '@lobehub/ui';
import { Unplug } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface DisconnectButtonProps {
  disabled?: boolean;
  name: string;
  onDisconnect: () => Promise<void>;
  onDisconnected?: () => void;
}

/** Removes the Feishu connection (its app secret and user token) after a confirmation. */
const DisconnectButton = memo<DisconnectButtonProps>(
  ({ disabled, name, onDisconnect, onDisconnected }) => {
    const { t } = useTranslation(['setting', 'tool', 'common']);
    const [loading, setLoading] = useState(false);

    return (
      <Button
        danger
        disabled={disabled}
        icon={<Icon icon={Unplug} />}
        loading={loading}
        size={'small'}
        onClick={() =>
          confirmModal({
            cancelText: t('cancel', { ns: 'common' }),
            content: t('connector.feishuCli.disconnectDesc', { ns: 'tool' }),
            okButtonProps: { danger: true },
            okText: t('tools.lobehubSkill.disconnect'),
            onOk: async () => {
              setLoading(true);
              try {
                await onDisconnect();
                onDisconnected?.();
              } catch (error) {
                toast.error(
                  t('connector.feishuCli.disconnectFailed', {
                    ns: 'tool',
                    reason: (error as Error).message,
                  }),
                );
              } finally {
                setLoading(false);
              }
            },
            title: t('tools.lobehubSkill.disconnectConfirm.title', { name }),
          })
        }
      >
        {t('tools.lobehubSkill.disconnect')}
      </Button>
    );
  },
);

DisconnectButton.displayName = 'FeishuCliDisconnectButton';

export default DisconnectButton;
