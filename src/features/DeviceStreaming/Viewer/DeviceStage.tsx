import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import { ActionIcon } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { RotateCcwIcon } from 'lucide-react';
import { memo, type RefObject, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { DeviceScene } from './client/deviceScene';
import type { ViewerClient } from './client/ViewerClient';
import HingeSlider from './HingeSlider';

const styles = stylex.create({
  aboveSlider: { insetBlockEnd: '48px' },
  device: { pointerEvents: 'none', position: 'absolute', inset: 0 },
  reset: {
    position: 'absolute',
    zIndex: 1,
    insetBlockEnd: '12px',
    insetInlineEnd: '12px',
  },
});

interface DeviceStageProps {
  body: DeviceBody;
  onReadyChange: (ready: boolean) => void;
  pictureRef: RefObject<HTMLCanvasElement | null>;
  viewer: ViewerClient;
}

const DeviceStage = memo<DeviceStageProps>(({ body, onReadyChange, pictureRef, viewer }) => {
  const { t } = useTranslation('device');
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<DeviceScene>(undefined);
  const [facingFront, setFacingFront] = useState(true);

  useEffect(() => {
    const host = hostRef.current;
    const picture = pictureRef.current;
    if (!host || !picture) return;
    let disposed = false;
    let stop = () => {};

    const start = async () => {
      const { DeviceScene } = await import('./client/deviceScene');
      if (disposed) return;
      // A canvas whose context was released cannot get another, so each scene brings its own.
      const canvas = document.createElement('canvas');
      Object.assign(canvas.style, { display: 'block', height: '100%', width: '100%' });
      const scene = new DeviceScene(canvas, picture, body, setFacingFront);
      host.append(canvas);
      sceneRef.current = scene;
      viewer.setPointLocator(scene.locate);
      const stopPicture = viewer.onPicture(scene.onPicture);
      const { hinge } = viewer;
      scene.fold(hinge.getAngle());
      const stopHinge = hinge.subscribe(() => scene.fold(hinge.getAngle()));
      const observer = new ResizeObserver(() => scene.resize(host.clientWidth, host.clientHeight));
      observer.observe(host);
      onReadyChange(true);
      stop = () => {
        observer.disconnect();
        stopPicture();
        stopHinge();
        viewer.setPointLocator(undefined);
        sceneRef.current = undefined;
        scene.dispose();
        canvas.remove();
      };
    };
    start().catch((error) => console.error('[DeviceStage] cannot draw the device', error));

    return () => {
      disposed = true;
      stop();
      onReadyChange(false);
      setFacingFront(true);
    };
  }, [body, onReadyChange, pictureRef, viewer]);

  return (
    <>
      <div
        aria-hidden
        ref={hostRef}
        {...stylex.props(styles.device, body.fold && styles.aboveSlider)}
      />
      {body.fold && <HingeSlider hinge={viewer.hinge} />}
      {!facingFront && (
        <span {...stylex.props(styles.reset)}>
          <ActionIcon
            aria-label={t('streaming.body.faceFront')}
            icon={RotateCcwIcon}
            size={{ blockSize: 32, size: ICON_SIZE.md }}
            title={t('streaming.body.faceFront')}
            tooltipProps={{ placement: 'top' }}
            variant={'outlined'}
            onClick={() => sceneRef.current?.faceFront()}
          />
        </span>
      )}
    </>
  );
});

DeviceStage.displayName = 'StreamDeviceStage';

export default DeviceStage;
