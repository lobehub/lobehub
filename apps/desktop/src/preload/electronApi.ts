import type { RendererMemoryInfo, ScreenCaptureSession } from '@lobechat/electron-client-ipc';
import { contextBridge, ipcRenderer } from 'electron';

import { readExposeStoresArg } from '~common/remoteDebugging';
import { STREAM_VIEWER_PORT_CHANNEL } from '~common/streaming/viewerPort';
import { readSystemLanguageArg } from '~common/systemLanguage';

import { electronBridge } from './electronBridge';
import { invoke } from './invoke';
import { onStreamInvoke } from './streamer';

const screenCaptureSessionListeners = new Set<(session: ScreenCaptureSession) => void>();

let latestScreenCaptureSession: ScreenCaptureSession | null = null;

ipcRenderer.on('screenCaptureSession', (_event, session: ScreenCaptureSession) => {
  latestScreenCaptureSession = session;

  for (const listener of screenCaptureSessionListeners) {
    listener(session);
  }
});

// The stream viewer's MessagePort to its host process arrives here in the isolated world; hand it
// to the page, which owns decoding and input.
ipcRenderer.on(STREAM_VIEWER_PORT_CHANNEL, (event) => {
  window.postMessage(STREAM_VIEWER_PORT_CHANNEL, '*', event.ports);
});

export const setupElectronApi = () => {
  // Use `contextBridge` APIs to expose Electron APIs to
  // renderer only if context isolation is enabled, otherwise
  // just add to the DOM global.

  try {
    contextBridge.exposeInMainWorld('electron', electronBridge);
  } catch (error) {
    console.error(error);
  }

  contextBridge.exposeInMainWorld('electronAPI', {
    getDesktopBootstrapIdentity: () => ipcRenderer.sendSync('desktop:get-bootstrap-identity'),
    getRendererMemoryInfo: async (): Promise<RendererMemoryInfo> => {
      const memory = await process.getProcessMemoryInfo();
      const heap = process.getHeapStatistics();
      const blink = process.getBlinkMemoryInfo();

      return {
        blink: { allocatedBytes: blink.allocated * 1024, totalBytes: blink.total * 1024 },
        heap: {
          limitBytes: heap.heapSizeLimit * 1024,
          mallocedBytes: heap.mallocedMemory * 1024,
          physicalBytes: heap.totalPhysicalSize * 1024,
          totalBytes: heap.totalHeapSize * 1024,
          usedBytes: heap.usedHeapSize * 1024,
        },
        privateBytes: memory.private * 1024,
        sharedBytes: memory.shared * 1024,
      };
    },
    invoke,
    onScreenCaptureSession: (listener: (session: ScreenCaptureSession) => void) => {
      screenCaptureSessionListeners.add(listener);

      if (latestScreenCaptureSession) {
        listener(latestScreenCaptureSession);
      }

      return () => {
        screenCaptureSessionListeners.delete(listener);
      };
    },
    onStreamInvoke,
  });

  const os = require('node:os');
  const osInfo = os.release();
  const darwinMajorVersion = Number(osInfo.split('.')[0]);

  contextBridge.exposeInMainWorld('lobeEnv', {
    chromeVersion: process.versions.chrome,
    darwinMajorVersion,
    electronVersion: process.versions.electron,
    exposeStores: readExposeStoresArg(process.argv),
    isMacTahoe: process.platform === 'darwin' && darwinMajorVersion >= 25,
    nodeVersion: process.versions.node,
    platform: process.platform,
    systemLanguage: readSystemLanguageArg(process.argv),
  });
};

export type SetupElectronApiFunction = typeof setupElectronApi;
