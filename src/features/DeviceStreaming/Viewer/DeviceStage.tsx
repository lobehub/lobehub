import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { DeviceBody } from '@lobechat/electron-client-ipc/streaming';
import { ActionIcon } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { RotateCcwIcon } from 'lucide-react';
import { memo, type RefObject, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import type { DeviceScene } from './client/deviceScene';
import { loadDeviceScene } from './client/loadDeviceScene';
import { loadFoldableModel } from './client/loadFoldableModel';
import type { ViewerClient } from './client/ViewerClient';
import HingeSlider from './HingeSlider';

const SLIDER_ROOM_PX = 48;

const styles = stylex.create({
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
  /** False takes the picture out of the device; `onShownChange` tells when it is flat again. */
  framed: boolean;
  /** The device is drawn over the flat picture now, or no longer is. */
  onShownChange: (shown: boolean) => void;
  pictureRef: RefObject<HTMLCanvasElement | null>;
  /** Starts from the flat picture instead of with the device already around it. */
  reveal: boolean;
  /** What `onShownChange` last told. */
  shown: boolean;
  viewer: ViewerClient;
}

const DeviceStage = memo<DeviceStageProps>(
  ({ body, framed, onShownChange, pictureRef, reveal, shown, viewer }) => {
    const { t } = useTranslation('device');
    const hostRef = useRef<HTMLDivElement>(null);
    const sceneRef = useRef<DeviceScene>(undefined);
    const startsFlat = useRef(reveal);
    const [facingFront, setFacingFront] = useState(true);

    useEffect(() => {
      const host = hostRef.current;
      const picture = pictureRef.current;
      if (!host || !picture) return;
      let disposed = false;
      let stop = () => {};

      const start = async () => {
        const [{ DeviceScene }, foldableModel] = await Promise.all([
          loadDeviceScene(),
          body.fold ? loadFoldableModel() : undefined,
        ]);
        if (disposed) return;
        // A canvas whose context was released cannot get another, so each scene brings its own.
        const canvas = document.createElement('canvas');
        Object.assign(canvas.style, { display: 'block', height: '100%', width: '100%' });
        const scene = new DeviceScene(canvas, picture, body, {
          flat: startsFlat.current,
          foldableModel,
          insetBottom: body.fold ? SLIDER_ROOM_PX : 0,
          onFacingFront: setFacingFront,
          // Within the frame that was just drawn, or both pictures are seen for one.
          // eslint-disable-next-line @eslint-react/dom-no-flush-sync
          onShown: (shown) => flushSync(() => onShownChange(shown)),
        });
        startsFlat.current = false;
        host.append(canvas);
        sceneRef.current = scene;
        viewer.setPointLocator(scene.locate);
        const stopPicture = viewer.onPicture(scene.onPicture);
        const { hinge } = viewer;
        scene.fold(hinge.getAngle());
        const stopHinge = hinge.subscribe(() => scene.fold(hinge.getAngle()));
        const observer = new ResizeObserver(() =>
          scene.resize(host.clientWidth, host.clientHeight),
        );
        observer.observe(host);
        scene.setFramed(true);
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
        onShownChange(false);
        setFacingFront(true);
      };
    }, [body, onShownChange, pictureRef, viewer]);

    useEffect(() => {
      sceneRef.current?.setFramed(framed);
    }, [framed]);

    return (
      <>
        <div aria-hidden ref={hostRef} {...stylex.props(styles.device)} />
        {body.fold && shown && <HingeSlider hinge={viewer.hinge} leaving={!framed} />}
        {framed && !facingFront && (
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
  },
);

DeviceStage.displayName = 'StreamDeviceStage';

export default DeviceStage;
