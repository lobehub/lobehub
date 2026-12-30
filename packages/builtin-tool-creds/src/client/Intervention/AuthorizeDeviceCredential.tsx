'use client';

import type { BuiltinInterventionProps } from '@lobechat/types';
import { Descriptions, Flexbox, Text } from '@lobehub/ui';
import { useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';

export const AuthorizeDeviceCredential = ({
  args,
  onApprovalBlockedChange,
}: BuiltinInterventionProps<Record<string, unknown>>) => {
  const { t } = useTranslation('plugin');
  const { credentialId, deviceId, key, workspaceId } = args;
  // Only explicit null means personal. Never let a missing scope or identifier
  // turn an incomplete request into a different, apparently valid grant.
  const complete =
    typeof credentialId === 'number' &&
    Number.isSafeInteger(credentialId) &&
    credentialId > 0 &&
    typeof deviceId === 'string' &&
    !!deviceId.trim() &&
    typeof key === 'string' &&
    !!key.trim() &&
    (workspaceId === null || (typeof workspaceId === 'string' && !!workspaceId.trim()));

  useLayoutEffect(() => {
    onApprovalBlockedChange?.(!complete);
  }, [complete, onApprovalBlockedChange]);

  if (!complete) return <Text>{t('builtins.lobe-creds.consent.incomplete')}</Text>;

  return (
    <Flexbox gap={8} paddingInline={10}>
      <Text weight={600}>{t('builtins.lobe-creds.apiName.authorizeDeviceCredential')}</Text>
      <Descriptions
        styles={{ content: { overflowWrap: 'anywhere' } }}
        items={[
          {
            children: (
              <>
                <bdi>{key}</bdi> (#{credentialId})
              </>
            ),
            label: t('builtins.lobe-creds.consent.credential'),
          },
          { children: <bdi>{deviceId}</bdi>, label: t('builtins.lobe-creds.consent.device') },
          {
            children:
              workspaceId === null
                ? t('builtins.lobe-remote-device.render.scope.personal')
                : t('builtins.lobe-creds.consent.workspace', { id: workspaceId }),
            label: t('builtins.lobe-creds.consent.scope'),
          },
        ]}
      />
      <Text>{t('builtins.lobe-creds.consent.limit')}</Text>
    </Flexbox>
  );
};
