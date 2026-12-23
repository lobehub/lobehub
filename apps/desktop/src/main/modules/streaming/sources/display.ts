import { execFile } from 'node:child_process';

import type { StreamLink } from '@lobechat/electron-client-ipc/streaming';

/** The largest picture sent: beyond 4K the encoder no longer holds 60 fps (M0 measurement). */
export const MAX_DISPLAY_OUTPUT = { height: 2160, width: 3840 };

const evenFloor = (value: number) => Math.max(2, Math.floor(value / 2) * 2);

/**
 * The capture size for the main display: its aspect ratio scaled to fit the viewer's screen,
 * 3840×2160 and the resolution the viewer chose (`maxShortSide`), never above its native pixels,
 * with even sides as the encoders need.
 */
export const fitDisplaySize = (
  display: { pixelHeight: number; pixelWidth: number },
  viewport?: { height: number; width: number },
  maxShortSide = Infinity,
): { height: number; width: number } => {
  const boundWidth = Math.min(MAX_DISPLAY_OUTPUT.width, viewport?.width ?? Infinity);
  const boundHeight = Math.min(MAX_DISPLAY_OUTPUT.height, viewport?.height ?? Infinity);
  const scale = Math.min(
    1,
    boundWidth / display.pixelWidth,
    boundHeight / display.pixelHeight,
    maxShortSide / Math.min(display.pixelWidth, display.pixelHeight),
  );
  return {
    height: evenFloor(display.pixelHeight * scale),
    width: evenFloor(display.pixelWidth * scale),
  };
};

/**
 * The viewer screen a capture is fitted to. On the LAN there is bandwidth for the full 4K, which
 * keeps the picture sharp when the viewer zooms in or the Mac's UI is denser than the viewer's
 * screen; over the internet the picture is no larger than the viewer can show.
 */
export const captureViewport = (
  link: StreamLink | undefined,
  viewport: { height: number; width: number } | undefined,
) => (link === 'lan' ? undefined : viewport);

/** Opens a Privacy & Security pane in System Settings on this Mac, for the person sitting at it. */
export const openPrivacySettings = (pane: 'Accessibility' | 'ScreenCapture') => {
  execFile(
    'open',
    [`x-apple.systempreferences:com.apple.preference.security?Privacy_${pane}`],
    () => {
      // Best effort: the error the viewer gets already says what to grant.
    },
  );
};
