import { ipcRenderer, webUtils } from 'electron';

/**
 * Listener shape the renderer registers for main-process broadcasts. The first
 * argument stands in for the Electron event and is always an empty object (see
 * `subscribe`).
 */
type BroadcastListener = (event: Record<string, never>, ...args: unknown[]) => void;

const subscribe = (channel: string, listener: BroadcastListener, once: boolean): (() => void) => {
  // Never hand the real `IpcRendererEvent` to the page: it carries `sender`,
  // which is the full `ipcRenderer` and would let page code send on any
  // channel. Renderer listeners only read the payload.
  const wrapped = (_event: unknown, ...args: unknown[]) => listener({}, ...args);

  if (once) ipcRenderer.once(channel, wrapped);
  else ipcRenderer.on(channel, wrapped);

  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
};

/**
 * What the renderer gets as `window.electron`.
 *
 * Kept to what the app actually uses: listening to main-process broadcasts and
 * resolving a dropped file's local path. Calls into the main process go through
 * `window.electronAPI.invoke`, which unwraps error envelopes. The main
 * process's environment variables are not exposed: the renderer has no use for
 * them and they include the user's credentials.
 */
export const electronBridge = {
  ipcRenderer: {
    on: (channel: string, listener: BroadcastListener) => subscribe(channel, listener, false),
    once: (channel: string, listener: BroadcastListener) => subscribe(channel, listener, true),
  },
  process: {
    platform: process.platform,
    versions: { ...process.versions },
  },
  webUtils: {
    getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  },
};

export type ElectronBridge = typeof electronBridge;
