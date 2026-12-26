'use client';

import { toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import FeishuCliConnectModal from './FeishuCliConnectModal';
import { type FeishuCliStep, getInitialFeishuCliStep } from './flow';
import type { useFeishuCliConnection } from './useFeishuCliConnection';

/**
 * Opens the Feishu connect dialog where the connection stands: an existing
 * app only needs authorizing again. Render `modal` once next to the trigger.
 */
export const useFeishuCliConnect = (connection: ReturnType<typeof useFeishuCliConnection>) => {
  const { t } = useTranslation('tool');
  const [open, setOpen] = useState(false);
  const [initialStep, setInitialStep] = useState<FeishuCliStep>('app');

  const start = () => {
    setInitialStep(getInitialFeishuCliStep(connection.state));
    setOpen(true);
  };

  const modal = (
    <FeishuCliConnectModal
      initialStep={initialStep}
      open={open}
      onClose={() => setOpen(false)}
      onConnected={() => {
        setOpen(false);
        toast.success(t('connector.feishuCli.connected'));
        void connection.refresh();
      }}
    />
  );

  return { modal, start };
};
