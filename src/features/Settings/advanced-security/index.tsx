'use client';

import { isDesktop } from '@lobechat/const';
import { Alert, Flexbox } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';
import { Navigate, useSearchParams } from 'react-router';

import { AdvancedSecurityFormSkeleton } from '@/components/Skeleton/Settings/tabs/AdvancedSecurity';
import SettingHeader from '@/features/Settings/features/SettingHeader';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { PASSKEY_REQUEST_PARAM } from './const';
import DeviceSecurity from './DeviceSecurity';
import MasterKeyRecovery from './MasterKeyRecovery';
import PasskeyRequest from './PasskeyRequest';
import RegisteredDevices from './RegisteredDevices';
import { useAdvancedSecurityFeature } from './useAdvancedSecurityFeature';

const Page = ({ showSettingHeader = true }: { showSettingHeader?: boolean }) => {
  const { t } = useTranslation('setting');
  const [searchParams] = useSearchParams();
  const passkeyRequest = isDesktop ? null : searchParams.get(PASSKEY_REQUEST_PARAM);
  const { enabled, ready } = useAdvancedSecurityFeature();
  // Keys are registered with the API service in Go, whichever API is chosen in Labs.
  const available = useServerConfigStore(serverConfigSelectors.enableGoApi);

  if (!ready) return <AdvancedSecurityFormSkeleton />;
  // A saved link opens the settings home while the flag is off.
  if (!enabled) return <Navigate replace to={'/settings'} />;

  const content = isDesktop ? (
    <DeviceSecurity />
  ) : passkeyRequest ? (
    <PasskeyRequest id={passkeyRequest} key={passkeyRequest} />
  ) : (
    <>
      <Alert
        showIcon
        description={t('deviceSecurity.desktopOnly.desc')}
        title={t('deviceSecurity.desktopOnly.title')}
        type={'secondary'}
        variant={'filled'}
      />
      <MasterKeyRecovery />
      <RegisteredDevices />
    </>
  );

  return (
    <>
      {showSettingHeader && <SettingHeader title={t('advancedSecurity.title')} />}
      <Flexbox gap={16}>
        {available ? (
          <>
            <Alert
              showIcon
              description={t('advancedSecurity.notice.desc')}
              title={t('advancedSecurity.notice.title')}
              type={'warning'}
              variant={'filled'}
            />
            {content}
          </>
        ) : (
          <Alert
            showIcon
            description={t('advancedSecurity.unsupported.desc')}
            title={t('advancedSecurity.unsupported.title')}
            type={'warning'}
            variant={'filled'}
          />
        )}
      </Flexbox>
    </>
  );
};

export default Page;
