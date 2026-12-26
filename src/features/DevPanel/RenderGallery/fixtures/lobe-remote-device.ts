'use client';

import { defineFixtures, single, variants } from './_helpers';

const studio = {
  deviceId: 'device-studio',
  friendlyName: 'Studio',
  hostname: 'mac-studio.local',
  lastSeen: '2026-12-26T07:00:00.000Z',
  online: true,
  platform: 'darwin',
  scope: 'personal',
};

export default defineFixtures({
  identifier: 'lobe-remote-device',
  fixtures: {
    activateDevice: variants([
      {
        args: { deviceId: studio.deviceId },
        label: 'Connected',
        pluginState: { activatedDevice: studio },
      },
      {
        args: { deviceId: 'device-build' },
        content: 'The device is offline. Ask the user to start it, then try again.',
        label: 'Offline',
      },
    ]),
    listOnlineDevices: single({
      pluginState: {
        devices: [
          studio,
          {
            deviceId: 'device-build',
            hostname: 'build-01',
            lastSeen: '2026-12-25T07:00:00.000Z',
            online: false,
            platform: 'linux',
            scope: 'workspace',
          },
        ],
      },
    }),
  },
});
