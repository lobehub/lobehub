import { ActionIcon, Center, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { AppWindowIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useRelayOnly } from '@/features/DeviceStreaming/useRelayOnly';
import StreamViewer from '@/features/DeviceStreaming/Viewer';
import type { ViewerClient } from '@/features/DeviceStreaming/Viewer/client/ViewerClient';
import { isDesktopValue } from '@/features/DeviceStreaming/Viewer/client/viewerState';
import { useViewerSnapshot } from '@/features/DeviceStreaming/Viewer/useViewerClient';
import { electronStreamingService } from '@/services/electron/streaming';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';

import { usePortalStream } from './usePortalStream';

const styles = stylex.create({
  toolbar: {
    flex: 'none',
    gap: '4px',
    alignItems: 'center',
    minHeight: '40px',
    paddingInline: '8px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
});

interface PortalStreamProps {
  deviceId?: string;
  deviceName: string;
  viewer: ViewerClient;
}

const PortalStream = memo<PortalStreamProps>(({ deviceId, deviceName, viewer }) => {
  const { t } = useTranslation('device');
  const snapshot = useViewerSnapshot(viewer);
  const clearPortalStack = useChatStore((s) => s.clearPortalStack);
  const relayOnly = useRelayOnly();

  const openInWindow = (deviceId: string) => {
    const udid =
      snapshot.streaming && !isDesktopValue(snapshot.streaming) ? snapshot.streaming : undefined;
    clearPortalStack();
    void electronStreamingService.openStreamViewer({ deviceId, deviceName, relayOnly, udid });
  };

  return (
    <StreamViewer
      simulatorsOnly
      close={{ label: t('streaming.ended.closePortal'), onClose: clearPortalStack }}
      deviceId={deviceId}
      name={deviceName}
      snapshot={snapshot}
      viewer={viewer}
      renderTitleBar={({ actions, picker }) => (
        <Flexbox horizontal {...stylex.props(styles.toolbar)}>
          <Flexbox flex={1} style={{ minWidth: 0 }}>
            {picker}
          </Flexbox>
          {actions}
          {deviceId && (
            <ActionIcon
              aria-label={t('streaming.portal.openInWindow')}
              icon={AppWindowIcon}
              size={{ blockSize: 28, size: 16 }}
              title={t('streaming.portal.openInWindow')}
              tooltipProps={{ placement: 'bottom' }}
              onClick={() => openInWindow(deviceId)}
            />
          )}
        </Flexbox>
      )}
    />
  );
});

PortalStream.displayName = 'PortalDeviceStream';

const Body = memo(() => {
  const { t } = useTranslation('device');
  const view = useChatStore(chatPortalSelectors.deviceStreamPortal);
  const { error, viewer } = usePortalStream({
    deviceId: view?.deviceId,
    enabled: !!view,
    preferredUdid: view?.udid,
  });

  if (!view) return null;
  if (error)
    return (
      <Center flex={1} padding={24}>
        <Text type={'secondary'}>{t('streaming.openFailed', { message: error })}</Text>
      </Center>
    );
  if (!viewer) return null;

  return (
    <Flexbox flex={1} style={{ minHeight: 0 }}>
      <PortalStream
        deviceId={view.deviceId}
        deviceName={view.deviceName ?? view.deviceId ?? 'Mac'}
        key={view.deviceId ?? 'local'}
        viewer={viewer}
      />
    </Flexbox>
  );
});

Body.displayName = 'PortalDeviceStreamBody';

export default Body;
