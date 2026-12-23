import type { StreamWindowEntry } from '@lobechat/electron-client-ipc/streaming';
import type { MacWindow, MainDisplay, ScreenFrame } from '@lobechat/electron-mac-stream';

import { fitDisplaySize } from './display';

/** What the viewer is told about each window: enough to pick one, nothing about where it is. */
export const toWindowEntries = (windows: MacWindow[]): StreamWindowEntry[] =>
  windows.map(({ app, id, title }) => ({ app: app.slice(0, 200), id, title: title.slice(0, 500) }));

/**
 * The capture size for a window: its points at the main display's backing scale, fitted to the
 * viewer's screen, 4K and the viewer's chosen resolution like the display.
 */
export const fitWindowSize = (
  frame: ScreenFrame,
  display: Pick<MainDisplay, 'pixelWidth' | 'width'>,
  viewport?: { height: number; width: number },
  maxShortSide?: number,
) => {
  const scale = display.width > 0 ? display.pixelWidth / display.width : 1;
  return fitDisplaySize(
    {
      pixelHeight: Math.max(2, Math.round(frame.height * scale)),
      pixelWidth: Math.max(2, Math.round(frame.width * scale)),
    },
    viewport,
    maxShortSide,
  );
};

/** Whether the window changed size enough that its capture should be reopened at the new one. */
export const windowResized = (previous: ScreenFrame, next: ScreenFrame) =>
  Math.abs(previous.width - next.width) >= 2 || Math.abs(previous.height - next.height) >= 2;
