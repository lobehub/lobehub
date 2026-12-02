import { describe, expect, it } from 'vitest';

import { labelDevices } from './deviceLabel';

describe('labelDevices', () => {
  it('keeps unique names bare', () => {
    const labels = labelDevices([
      { deviceId: 'aaaaaaaa', hostname: 'mac' },
      { deviceId: 'bbbbbbbb', friendlyName: 'Work', hostname: 'mac' },
    ]);
    expect(labels.get('aaaaaaaa')).toBe('mac');
    expect(labels.get('bbbbbbbb')).toBe('Work');
  });

  it('lengthens the id fragment when siblings share their first characters', () => {
    const labels = labelDevices([
      { deviceId: 'device-cli-1', hostname: 'box' },
      { deviceId: 'device-cli-2', hostname: 'box' },
    ]);
    expect(labels.get('device-cli-1')).toBe('box (device-cli-1)');
    expect(labels.get('device-cli-2')).toBe('box (device-cli-2)');
  });

  it('tells apart connections on one host by client type and id', () => {
    const labels = labelDevices([
      { channels: [{ channel: 'cli' }], deviceId: 'a1b2c3ffff', hostname: 'mac' },
      { channels: [{ channel: 'desktop' }], deviceId: 'd4e5f6ffff', hostname: 'mac' },
      { deviceId: '123456ffff', hostname: 'mac' },
    ]);
    expect(labels.get('a1b2c3ffff')).toBe('mac (CLI · a1b2c3)');
    expect(labels.get('d4e5f6ffff')).toBe('mac (Desktop · d4e5f6)');
    expect(labels.get('123456ffff')).toBe('mac (123456)');
  });
});
