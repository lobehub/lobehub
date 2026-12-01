'use client';

import { Flexbox, Tabs } from '@lobehub/ui';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import DevicePools from './index';

/** The search param naming the open tab of the Devices settings page. */
export const DEVICES_TAB_PARAM = 'tab';

/**
 * The Devices settings page: the device list (default) and the device pools
 * (`?tab=pools`), kept in the URL so a reload or a shared link opens the same tab.
 */
const DevicesPageTabs = ({ devices }: { devices: ReactNode }) => {
  const { t } = useTranslation('setting');
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get(DEVICES_TAB_PARAM) === 'pools' ? 'pools' : 'devices';

  const setTab = (next: string) => {
    if (next === tab) return;
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next === 'pools') params.set(DEVICES_TAB_PARAM, 'pools');
        else params.delete(DEVICES_TAB_PARAM);
        return params;
      },
      { replace: true },
    );
  };

  return (
    <Flexbox gap={16}>
      <Tabs
        activeKey={tab}
        style={{ flex: 'none', width: 'fit-content' }}
        variant={'rounded'}
        items={[
          { key: 'devices', label: t('devicePools.tabs.devices') },
          { key: 'pools', label: t('devicePools.tabs.pools') },
        ]}
        onChange={setTab}
      />
      {tab === 'pools' ? <DevicePools /> : devices}
    </Flexbox>
  );
};

export default DevicesPageTabs;
