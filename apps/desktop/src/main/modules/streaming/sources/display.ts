import { execFile } from 'node:child_process';

import type { StreamLink, StreamScale } from '@lobechat/electron-client-ipc/streaming';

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
 * The viewer screen a capture is fitted to, if any. The viewer's 2x asks for the full detail
 * whatever its screen; 1x and the automatic choice off the LAN keep the picture no larger than the
 * viewer can show. On the LAN there is bandwidth for the full 4K, which keeps the picture sharp
 * when the Mac's UI is denser than the viewer's screen.
 */
export const captureViewport = (
  link: StreamLink | undefined,
  viewport: { height: number; width: number } | undefined,
  scale?: StreamScale,
) => {
  if (scale === 2) return undefined;
  if (scale === 1) return viewport;
  return link === 'lan' ? undefined : viewport;
};

/** The display as captured at `scale`: at 1x its pixels are its points. */
export const atDensity = <
  T extends { height: number; pixelHeight: number; pixelWidth: number; width: number },
>(
  display: T,
  scale: StreamScale | undefined,
): T =>
  scale === 1 ? { ...display, pixelHeight: display.height, pixelWidth: display.width } : display;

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
