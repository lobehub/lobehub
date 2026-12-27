import { describe, expect, it } from 'vitest';

import { adbCandidates, parseAdbDevices } from '../adb';
import { androidKeycodeForCode, MetaState } from '../keycodes';

describe('parseAdbDevices', () => {
  it('lists phones with their model, usable ones first', () => {
    const output = [
      'List of devices attached',
      'R5CT1234      unauthorized usb:1-1 transport_id:3',
      '1A2B3C4D      device usb:1-2 product:husky model:Pixel_8_Pro device:husky transport_id:1',
      '192.168.1.5:5555 offline transport_id:2',
      'emulator-5554 recovery transport_id:4',
      '',
    ].join('\n');
    expect(parseAdbDevices(output)).toEqual([
      { model: 'Pixel 8 Pro', serial: '1A2B3C4D', state: 'device' },
      { model: '192.168.1.5:5555', serial: '192.168.1.5:5555', state: 'offline' },
      { model: 'R5CT1234', serial: 'R5CT1234', state: 'unauthorized' },
    ]);
  });

  it('ignores the daemon start-up lines', () => {
    expect(
      parseAdbDevices(
        '* daemon not running; starting now at tcp:5037\n* daemon started successfully\nList of devices attached\n',
      ),
    ).toEqual([]);
  });
});

describe('adbCandidates', () => {
  it('looks at $ADB, the SDKs, Homebrew and PATH, in that order and without duplicates', () => {
    const candidates = adbCandidates(
      { ADB: '/custom/adb', ANDROID_HOME: '/sdk', PATH: '/opt/homebrew/bin:/usr/bin' },
      '/Users/me',
      'darwin',
    );
    expect(candidates).toEqual([
      '/custom/adb',
      '/sdk/platform-tools/adb',
      '/Users/me/Library/Android/sdk/platform-tools/adb',
      '/opt/homebrew/bin/adb',
      '/usr/local/bin/adb',
      '/usr/bin/adb',
    ]);
  });
});

describe('keycodes', () => {
  it('maps letters, digits and named keys to Android keycodes', () => {
    expect(androidKeycodeForCode('KeyA')).toBe(29);
    expect(androidKeycodeForCode('KeyZ')).toBe(54);
    expect(androidKeycodeForCode('Digit0')).toBe(7);
    expect(androidKeycodeForCode('Backspace')).toBe(67);
    expect(androidKeycodeForCode('F13')).toBeUndefined();
  });

  it('carries held modifiers as meta state', () => {
    const meta = new MetaState();
    expect(meta.update('ShiftLeft', 'down')).toBe(0x41);
    expect(meta.update('KeyA', 'down')).toBe(0x41);
    expect(meta.update('ShiftLeft', 'up')).toBe(0);
  });
});
