import {
  DEVICE_REMOTE_CONTROL_METADATA_KEY,
  DEVICE_STREAMING_METADATA_KEY,
  DEVICE_TERMINAL_METADATA_KEY,
} from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setRemoteControlFacts } from '@/modules/streaming/native/remoteControlCondition';
import { setRemoteControlServiceState } from '@/modules/streaming/native/remoteControlService';

import { getDesktopDeviceMetadata } from './deviceMetadata';

vi.mock('electron', () => ({ app: { getVersion: () => '2.4.0' } }));

const cloud = { streaming: true };

describe('getDesktopDeviceMetadata', () => {
  it('reports which app it is, its version and that this desktop serves remote terminals', () => {
    expect(getDesktopDeviceMetadata(cloud)).toMatchObject({
      app: 'lobehub',
      appVersion: '2.4.0',
      [DEVICE_TERMINAL_METADATA_KEY]: '1',
    });
  });

  describe('streaming', () => {
    const platform = process.platform;
    const setPlatform = (value: NodeJS.Platform) =>
      Object.defineProperty(process, 'platform', { configurable: true, value });
    afterEach(() => {
      setPlatform(platform);
      setRemoteControlServiceState('unknown');
      setRemoteControlFacts({ accountMatches: false, otherProtocol: false, otherUser: false });
    });

    it('reports that a Mac publishes streams', () => {
      setPlatform('darwin');
      expect(getDesktopDeviceMetadata(cloud)[DEVICE_STREAMING_METADATA_KEY]).toBe('1');
    });

    it('does not on other platforms, which can only view', () => {
      setPlatform('linux');
      expect(getDesktopDeviceMetadata(cloud)).not.toHaveProperty(DEVICE_STREAMING_METADATA_KEY);
      expect(getDesktopDeviceMetadata(cloud)).not.toHaveProperty(
        DEVICE_REMOTE_CONTROL_METADATA_KEY,
      );
    });

    it('says Windows supports remote control but has it off while the service is not running', () => {
      setPlatform('win32');
      setRemoteControlServiceState('missing');
      expect(getDesktopDeviceMetadata(cloud)).not.toHaveProperty(DEVICE_STREAMING_METADATA_KEY);
      expect(getDesktopDeviceMetadata(cloud)[DEVICE_REMOTE_CONTROL_METADATA_KEY]).toBe('off');
    });

    it('reports that Windows publishes once its service runs for this account', () => {
      setPlatform('win32');
      setRemoteControlServiceState('running');
      setRemoteControlFacts({ accountMatches: true });
      expect(getDesktopDeviceMetadata(cloud)[DEVICE_STREAMING_METADATA_KEY]).toBe('1');
      expect(getDesktopDeviceMetadata(cloud)).not.toHaveProperty(
        DEVICE_REMOTE_CONTROL_METADATA_KEY,
      );
    });

    it('reports remote control off to an account other than the one it was turned on for', () => {
      setPlatform('win32');
      setRemoteControlServiceState('running');
      expect(getDesktopDeviceMetadata(cloud)).not.toHaveProperty(DEVICE_STREAMING_METADATA_KEY);
      expect(getDesktopDeviceMetadata(cloud)[DEVICE_REMOTE_CONTROL_METADATA_KEY]).toBe('off');
    });

    it('tells viewers when another Windows user is at the PC', () => {
      setPlatform('win32');
      setRemoteControlServiceState('running');
      setRemoteControlFacts({ accountMatches: true, otherUser: true });
      expect(getDesktopDeviceMetadata(cloud)).not.toHaveProperty(DEVICE_STREAMING_METADATA_KEY);
      expect(getDesktopDeviceMetadata(cloud)[DEVICE_REMOTE_CONTROL_METADATA_KEY]).toBe('otherUser');
    });

    it('claims no remote view when signed in to a self-hosted server', () => {
      setPlatform('darwin');
      expect(getDesktopDeviceMetadata({ streaming: false })).not.toHaveProperty(
        DEVICE_STREAMING_METADATA_KEY,
      );
      setPlatform('win32');
      setRemoteControlServiceState('missing');
      expect(getDesktopDeviceMetadata({ streaming: false })).not.toHaveProperty(
        DEVICE_REMOTE_CONTROL_METADATA_KEY,
      );
    });
  });
});
