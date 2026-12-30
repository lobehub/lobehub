import { DEVICE_STREAMING_METADATA_KEY, DEVICE_TERMINAL_METADATA_KEY } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getDesktopDeviceMetadata } from './deviceMetadata';

vi.mock('electron', () => ({ app: { getVersion: () => '2.4.0' } }));

describe('getDesktopDeviceMetadata', () => {
  it('reports which app it is, its version and that this desktop serves remote terminals', () => {
    expect(getDesktopDeviceMetadata()).toMatchObject({
      app: 'lobehub',
      appVersion: '2.4.0',
      [DEVICE_TERMINAL_METADATA_KEY]: '1',
    });
  });

  describe('streaming', () => {
    const platform = process.platform;
    const setPlatform = (value: NodeJS.Platform) =>
      Object.defineProperty(process, 'platform', { configurable: true, value });
    afterEach(() => setPlatform(platform));

    it('reports that a Mac publishes streams', () => {
      setPlatform('darwin');
      expect(getDesktopDeviceMetadata()[DEVICE_STREAMING_METADATA_KEY]).toBe('1');
    });

    it('does not on other platforms, which can only view', () => {
      setPlatform('linux');
      expect(getDesktopDeviceMetadata()).not.toHaveProperty(DEVICE_STREAMING_METADATA_KEY);
    });

    it('does not on Windows while Windows publishing is switched off', () => {
      setPlatform('win32');
      expect(getDesktopDeviceMetadata()).not.toHaveProperty(DEVICE_STREAMING_METADATA_KEY);
    });
  });
});
