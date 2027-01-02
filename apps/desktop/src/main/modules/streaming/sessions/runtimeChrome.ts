import path from 'node:path';

import { app, Menu, nativeImage, Tray as ElectronTray } from 'electron';

import { resourcesDir } from '@/const/dir';

import type { PresenceTray } from '../consent/publishingPresence';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * The app menu while a viewer window is focused. Its shortcuts are shown but not registered, so
 * the keys reach the stream; the items stay reachable with the mouse.
 */
export const buildViewerMenu = (t: Translate) =>
  Menu.buildFromTemplate([
    ...(process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              {
                accelerator: 'Command+Q',
                click: () => app.quit(),
                label: t('file.quit'),
                registerAccelerator: false,
              },
            ],
          },
        ]
      : []),
    {
      label: t('window.title'),
      submenu: [
        {
          accelerator: 'CommandOrControl+W',
          click: (_item, window) => window?.close(),
          label: t('window.close'),
          registerAccelerator: false,
        },
      ],
    },
  ]);

/**
 * A menubar item of its own: it must show while streaming even when the app tray is hidden. macOS
 * shows its title in the menu bar; Windows has no tray titles, so it gets the app's icon in the
 * notification area with the title as its tooltip.
 */
export const createPresenceTray = (): PresenceTray => {
  const mac = process.platform === 'darwin';
  const tray = new ElectronTray(
    mac
      ? nativeImage.createEmpty()
      : nativeImage.createFromPath(path.join(resourcesDir, 'tray.png')),
  );
  return {
    destroy: () => tray.destroy(),
    setMenu: (items) =>
      tray.setContextMenu(
        Menu.buildFromTemplate(
          items.map((item) =>
            item.type === 'separator'
              ? { type: 'separator' }
              : item.type === 'info'
                ? { enabled: false, label: item.label }
                : { click: item.onClick, label: item.label },
          ),
        ),
      ),
    setTitle: (title) => (mac ? tray.setTitle(title) : tray.setToolTip(title)),
  };
};
