'use client';

import { DOWNLOAD_URL } from '@lobechat/const';
import { Alert, Button, Flexbox, Icon } from '@lobehub/ui';
import { DownloadIcon, LaptopMinimalIcon, TerminalIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { mountImperative } from '@/components/ImperativeMount';
import { DeviceConnectModal } from '@/features/DeviceManager';

const openCliConnect = () =>
  mountImperative(({ close, open }) => (
    <DeviceConnectModal initialTab={'cli'} open={open} scope={'personal'} onClose={close} />
  ));

/**
 * Web-only: shown instead of the install button for a server that runs only on
 * the user's computer (pure stdio, or an HTTP endpoint on localhost), which
 * the web app cannot install. Points at the two ways that can run it.
 */
const LocalOnlyGuide = () => {
  const { t } = useTranslation('discover');

  return (
    <Alert
      showIcon={false}
      description={
        <Flexbox gap={12}>
          {t('mcp.details.localOnly.desc')}
          <Flexbox gap={8}>
            <a href={DOWNLOAD_URL.default} rel="noreferrer" target="_blank">
              <Button block icon={<Icon icon={DownloadIcon} />} variant={'primary'}>
                {t('mcp.details.localOnly.downloadDesktop')}
              </Button>
            </a>
            <Button block icon={<Icon icon={TerminalIcon} />} onClick={openCliConnect}>
              {t('mcp.details.localOnly.connectCli')}
            </Button>
          </Flexbox>
        </Flexbox>
      }
      title={
        <Flexbox horizontal align={'center'} gap={6}>
          <Icon icon={LaptopMinimalIcon} />
          {t('mcp.details.localOnly.title')}
        </Flexbox>
      }
    />
  );
};

export default LocalOnlyGuide;
