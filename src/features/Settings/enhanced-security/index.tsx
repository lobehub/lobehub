'use client';

import { isDesktop } from '@lobechat/const';
import { Alert, Flexbox } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';

import { EnhancedSecurityFormSkeleton } from '@/components/Skeleton/Settings/tabs/EnhancedSecurity';
import SettingHeader from '@/features/Settings/features/SettingHeader';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import DeviceSecurity from './DeviceSecurity';
import { useEnhancedSecurityFeature } from './useEnhancedSecurityFeature';

const Page = ({ showSettingHeader = true }: { showSettingHeader?: boolean }) => {
  const { t } = useTranslation('setting');
  const { enabled, ready } = useEnhancedSecurityFeature();
  // Keys are registered with the API service in Go, whichever API is chosen in Labs.
  const available = useServerConfigStore(serverConfigSelectors.enableGoApi);

  if (!ready) return <EnhancedSecurityFormSkeleton />;
  // A saved link opens the settings home while the flag is off.
  if (!enabled) return <Navigate replace to={'/settings'} />;

  const content = isDesktop ? (
    <DeviceSecurity />
  ) : (
    <Alert
      showIcon
      description={t('deviceSecurity.desktopOnly.desc')}
      title={t('deviceSecurity.desktopOnly.title')}
      type={'secondary'}
      variant={'filled'}
    />
  );

  return (
    <>
      {showSettingHeader && <SettingHeader title={t('enhancedSecurity.title')} />}
      <Flexbox gap={16}>
        {available ? (
          <>
            <Alert
              showIcon
              description={t('enhancedSecurity.notice.desc')}
              title={t('enhancedSecurity.notice.title')}
              type={'info'}
              variant={'filled'}
            />
            {content}
          </>
        ) : (
          <Alert
            showIcon
            description={t('enhancedSecurity.unsupported.desc')}
            title={t('enhancedSecurity.unsupported.title')}
            type={'warning'}
            variant={'filled'}
          />
        )}
      </Flexbox>
    </>
  );
};

export default Page;
