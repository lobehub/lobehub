'use client';

import type { DeviceVisibility } from '@lobechat/types';
import { memo, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';

import { DeviceConnectModal, DeviceDetailPage, DeviceManager } from '@/features/DeviceManager';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

/**
 * Workspace device settings: splits managed cloud machines, shared self-hosted
 * servers (`public`, counted against the workspace quota), and the caller's
 * personal workspace devices (`private`, unlimited). Clicking connect on the
 * Self-hosted tab enrolls `--public` (with the quota gate when full); on the
 * Personal or Cloud tabs it registers privately first.
 */
const WorkspaceDevicesSetting = memo(() => {
  const [open, setOpen] = useState(false);
  const [connectVisibility, setConnectVisibility] = useState<DeviceVisibility>('private');
  const { sub: deviceId } = useParams<{ sub?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useWorkspaceAwareNavigate();

  // Deep link from limit notices: open the workspace connect modal for the
  // shared public pool so it lands directly in the full-quota upgrade/manage gate.
  useEffect(() => {
    if (!searchParams.get('connect') || deviceId) return;

    setConnectVisibility('public');
    setOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete('connect');
    setSearchParams(next, { replace: true });
  }, [deviceId, searchParams, setSearchParams]);

  const handleConnect = (_tab?: 'cli' | 'desktop', visibility: DeviceVisibility = 'private') => {
    setConnectVisibility(visibility);
    setOpen(true);
  };

  if (deviceId)
    return (
      <DeviceDetailPage
        deviceId={deviceId}
        scope={'workspace'}
        onBack={() => navigate('/settings/devices')}
      />
    );

  return (
    <>
      <DeviceManager
        scope={'workspace'}
        onConnect={handleConnect}
        onOpenDevice={(id) => navigate(`/settings/devices/${encodeURIComponent(id)}`)}
      />

      <DeviceConnectModal
        open={open}
        scope={'workspace'}
        visibility={connectVisibility}
        onClose={() => setOpen(false)}
      />
    </>
  );
});

WorkspaceDevicesSetting.displayName = 'WorkspaceDevicesSetting';

export default WorkspaceDevicesSetting;
