import type { DeviceListItem } from '@lobechat/types';
import { ScreenShareIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useRemoteView } from '@/features/DeviceStreaming/useRemoteView';

import { ChevronRight, OverviewRow } from './OverviewRow';

/**
 * Opens a remote view of the topic's device when it is another computer of the user's own that can
 * be streamed, so the user can see what the agent is doing there (the app, a Mac's Simulator).
 */
export const RemoteViewRow = memo<{ device: DeviceListItem }>(({ device }) => {
  const { t } = useTranslation('device');
  const remoteView = useRemoteView(device);

  if (!remoteView.visible) return null;

  return (
    <OverviewRow
      icon={ScreenShareIcon}
      trailing={<ChevronRight />}
      value={t('streaming.remoteView')}
      title={t(
        device.platform === 'win32' ? 'streaming.remoteViewDescPc' : 'streaming.remoteViewDesc',
      )}
      onClick={() => void remoteView.open()}
    />
  );
});

RemoteViewRow.displayName = 'OverviewRemoteViewRow';
