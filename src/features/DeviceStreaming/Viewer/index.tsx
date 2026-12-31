'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { useLocalStorageState } from '@/hooks/useLocalStorageState';

import type { ViewerClient, ViewerSnapshot } from './client/ViewerClient';
import DeviceStage from './DeviceStage';
import FileTransfers from './FileTransfers';
import { canvasPictureGeometry } from './pictureGeometry';
import SourcePicker from './SourcePicker';
import StageOverlay from './StageOverlay';
import StatsPanel from './StatsPanel';
import SystemKeysNotice from './SystemKeysNotice';
import UnlockPanel from './UnlockPanel';
import { useRemoteCursor } from './useRemoteCursor';
import ViewerActions from './ViewerActions';
import WindowPicker from './WindowPicker';

/** How long after a pick the picker's trigger may still take focus back from the picture. */
const PICK_REFOCUS_WINDOW_MS = 1000;
const DEVICE_BODY_STORAGE_KEY = 'stream-viewer-device-body';

const styles = stylex.create({
  canvas: {
    display: 'block',
    width: '100%',
    height: '100%',
    objectFit: 'contain',
    // Keep the picture unobstructed while allowing forced-colors mode to show focus.
    outline: { 'default': null, ':focus-visible': '2px solid transparent' },
    outlineOffset: '-2px',
    touchAction: 'none',
  },
  // The device drawn below shows the picture; this keeps taking pointer and keys over it.
  canvasOverDevice: { position: 'relative', opacity: 0 },
  root: {
    overflow: 'hidden',
    backgroundColor: cssVar.colorBgLayout,
    backgroundImage: 'none',
  },
  stage: { position: 'relative', flex: '1', minHeight: 0 },
});

interface StreamViewerProps {
  /** Ends the view for its host: the viewer window closes, a Portal dismisses itself. */
  close: { label: string; onClose: () => void };
  deviceId?: string;
  /** The streamed device's name, for the stage's messages. */
  name: string;
  probe?: boolean;
  /** Renders the title bar around the source picker and actions. */
  renderTitleBar: (slots: { actions: ReactNode; picker: ReactNode }) => ReactNode;
  /** Leaves the Mac's desktop out of the picker, for hosts too small to show it. */
  simulatorsOnly?: boolean;
  snapshot: ViewerSnapshot;
  viewer: ViewerClient;
}

/**
 * The viewer window of a device streaming session: the streamed picture with input, and in the
 * title bar what is streamed (the Mac's desktop or a Simulator), sound, clipboard, Simulator
 * buttons, stream stats and the connection state.
 */
const StreamViewer = memo<StreamViewerProps>(
  ({ close, deviceId, name, probe = false, renderTitleBar, simulatorsOnly, snapshot, viewer }) => {
    const [statsOpen, setStatsOpen] = useState(probe);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [bodyWanted, setBodyWanted] = useLocalStorageState(DEVICE_BODY_STORAGE_KEY, false);
    const [deviceShown, setDeviceShown] = useState(false);
    // Only the button plays the reveal; a device that was left on is there from the start.
    const [revealing, setRevealing] = useState(false);
    const onDeviceShownChange = useCallback((shown: boolean) => {
      setDeviceShown(shown);
      if (shown) setRevealing(false);
    }, []);
    const body =
      snapshot.body && snapshot.body.udid === snapshot.streaming ? snapshot.body.body : undefined;

    useEffect(() => viewer.attachCanvas(canvasRef.current!), [viewer]);
    const [picture] = useState(() => canvasPictureGeometry(() => canvasRef.current));
    useRemoteCursor(canvasRef, snapshot);

    // Back to the picture after picking a source, so typing reaches the stream again. The picker's
    // popup returns focus to its trigger once its close animation ends, so focus that lands on the
    // trigger shortly after is handed back to the picture too.
    const focusPictureAfterPick = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.focus();
      const reclaim = (event: FocusEvent) => {
        if (event.target instanceof Element && event.target.closest('[role="combobox"]'))
          canvas.focus();
      };
      document.addEventListener('focusin', reclaim);
      setTimeout(() => document.removeEventListener('focusin', reclaim), PICK_REFOCUS_WINDOW_MS);
    };

    return (
      <Flexbox height={'100%'} width={'100%'} {...stylex.props(styles.root)}>
        {renderTitleBar({
          actions: (
            <ViewerActions
              bodyShown={body && bodyWanted}
              deviceName={name}
              foldable={!!body?.fold}
              snapshot={snapshot}
              statsOpen={statsOpen}
              viewer={viewer}
              onToggleStats={() => setStatsOpen((open) => !open)}
              onToggleBody={() => {
                setRevealing(!bodyWanted && !deviceShown);
                setBodyWanted(!bodyWanted);
              }}
            />
          ),
          picker: (
            <Flexbox horizontal align={'center'} gap={2} style={{ minWidth: 0 }}>
              <SourcePicker
                simulatorsOnly={simulatorsOnly}
                snapshot={snapshot}
                onSelect={(value) => {
                  viewer.selectSource(value);
                  focusPictureAfterPick();
                }}
              />
              {!simulatorsOnly && (
                <WindowPicker
                  snapshot={snapshot}
                  viewer={viewer}
                  onSelect={(value) => {
                    viewer.selectSource(value);
                    canvasRef.current?.focus();
                  }}
                />
              )}
            </Flexbox>
          ),
        })}
        <div {...stylex.props(styles.stage)}>
          {body && (bodyWanted || deviceShown) && (
            <DeviceStage
              body={body}
              framed={bodyWanted}
              key={snapshot.streaming}
              pictureRef={canvasRef}
              reveal={revealing}
              shown={deviceShown}
              viewer={viewer}
              onShownChange={onDeviceShownChange}
            />
          )}
          <canvas
            data-lobe-focus-ring="off"
            data-testid={'stream-canvas'}
            ref={canvasRef}
            tabIndex={0}
            {...stylex.props(styles.canvas, deviceShown && styles.canvasOverDevice)}
          />
          <StageOverlay
            closeLabel={close.label}
            deviceId={deviceId}
            deviceName={name}
            snapshot={snapshot}
            onClose={close.onClose}
            onReopenSource={(value) => {
              viewer.reopenSource(value);
              canvasRef.current?.focus();
            }}
          />
          <UnlockPanel deviceId={deviceId} deviceName={name} snapshot={snapshot} viewer={viewer} />
          <SystemKeysNotice deviceName={name} snapshot={snapshot} />
          {!simulatorsOnly && (
            <FileTransfers
              deviceName={name}
              picture={picture}
              snapshot={snapshot}
              viewer={viewer}
              onDropped={() => canvasRef.current?.focus()}
            />
          )}
          {statsOpen && <StatsPanel stats={snapshot.stats} />}
        </div>
      </Flexbox>
    );
  },
);

StreamViewer.displayName = 'StreamViewer';

export default StreamViewer;
