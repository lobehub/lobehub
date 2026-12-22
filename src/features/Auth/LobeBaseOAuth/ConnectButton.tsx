'use client';

import { Button, type ButtonProps, toast, Tooltip } from '@lobehub/ui';
import { LogInIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { usePermission } from '@/hooks/usePermission';

import {
  type LobeBaseOAuthErrorCode,
  type LobeBaseOAuthResult,
  useLobeBaseOAuth,
} from './useLobeBaseOAuth';

export interface LobeBaseConnectButtonProps {
  label?: string;
  onSuccess?: (result: LobeBaseOAuthResult) => void | Promise<void>;
  size?: ButtonProps['size'];
  variant?: ButtonProps['variant'];
}

const LobeBaseConnectButton = ({
  label,
  onSuccess,
  size,
  variant = 'primary',
}: LobeBaseConnectButtonProps) => {
  const { t } = useTranslation('modelProvider');
  const { allowed: canManageProvider, reason } = usePermission('manage_provider_key');

  const handleError = (code: LobeBaseOAuthErrorCode) => {
    const key =
      code === 'popupClosed'
        ? 'lobebase.oauth.popupClosed'
        : code === 'timeout'
          ? 'lobebase.oauth.timeout'
          : 'lobebase.oauth.error';
    toast.error(t(key));
  };

  const handleSuccess = async (result: LobeBaseOAuthResult) => {
    toast.success(t('lobebase.oauth.connected'));
    await onSuccess?.(result);
  };

  const { connect, isConnecting } = useLobeBaseOAuth({
    onError: handleError,
    onSuccess: handleSuccess,
  });

  const handleClick: ButtonProps['onClick'] = (event) => {
    event.stopPropagation();
    void connect();
  };

  const button = (
    <Button
      disabled={!canManageProvider}
      icon={LogInIcon}
      loading={isConnecting}
      size={size}
      variant={variant}
      onClick={handleClick}
    >
      {label ?? t('lobebase.oauth.connect')}
    </Button>
  );

  if (!canManageProvider && reason) {
    return <Tooltip title={reason}>{button}</Tooltip>;
  }

  return button;
};

export default LobeBaseConnectButton;
