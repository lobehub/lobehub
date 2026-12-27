'use client';

import { memo, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';

import { DeviceConnectModal, DeviceDetailPage, DeviceManager } from '@/features/DeviceManager';
import { parseConnectModalParam } from '@/features/DeviceManager/ownDeviceLimitGateView';

interface PageProps {
  mobile?: boolean;
}

const Page = memo<PageProps>(() => {
  const [open, setOpen] = useState(false);
  const [initialTab, setInitialTab] = useState<'cli' | 'desktop'>();
  // `/settings/devices/:sub` — the second level is one device's detail page.
  const { sub: deviceId } = useParams<{ sub?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  // Deep link from CLI (`lh connect`) or desktop gateway limit notices: open the
  // connect modal (which shows the full-quota upgrade/manage gate when full)
  // and clear the query param so reloads stay quiet.
  useEffect(() => {
    const parsed = parseConnectModalParam(searchParams.get('connect'));
    if (!parsed.open || deviceId) return;

    setInitialTab(parsed.initialTab);
    setOpen(true);

    const next = new URLSearchParams(searchParams);
    next.delete('connect');
    setSearchParams(next, { replace: true });
  }, [deviceId, searchParams, setSearchParams]);

  const handleConnect = (tab?: 'cli' | 'desktop') => {
    setInitialTab(tab);
    setOpen(true);
  };

  // Personal-only route: plain `navigate` keeps it out of any active workspace.
  const openDevice = (id: string) => navigate(`/settings/devices/${encodeURIComponent(id)}`);
  const backToList = () => navigate('/settings/devices');

  // Same toolbar + card grid as the workspace devices page. The personal pool
  // has no visibility tabs, and the shared settings header already shows the
  // page title, so the toolbar's leading slot stays empty.
  const list = (
    <DeviceManager scope={'personal'} onConnect={handleConnect} onOpenDevice={openDevice} />
  );

  const connectModal = (
    <DeviceConnectModal
      initialTab={initialTab}
      open={open}
      scope={'personal'}
      onClose={() => setOpen(false)}
    />
  );

  const content = deviceId ? (
    <DeviceDetailPage deviceId={deviceId} scope={'personal'} onBack={backToList} />
  ) : (
    list
  );

  // Desktop renders inside the shared settings header + container, mobile under
  // the mobile layout header.
  return (
    <>
      {content}
      {connectModal}
    </>
  );
});

Page.displayName = 'DevicesSettings';

export default Page;
