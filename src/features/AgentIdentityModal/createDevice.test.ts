import { describe, expect, it } from 'vitest';

import {
  createAgentDeviceAgencyConfig,
  resolveCreateAgentDeviceOptions,
  resolveCreatedAgentPath,
  stepCreateAgentDevice,
} from './createDevice';

describe('resolveCreateAgentDeviceOptions', () => {
  it('leads with auto, lists no cloud host by default, and never offers this computer on the web', () => {
    expect(resolveCreateAgentDeviceOptions(false)).toEqual(['auto', 'sandbox']);
    expect(resolveCreateAgentDeviceOptions(false, 'hidden')).toEqual(['auto', 'sandbox']);
  });

  it('offers this computer on the desktop app', () => {
    expect(resolveCreateAgentDeviceOptions(true)).toEqual(['auto', 'local', 'sandbox']);
  });

  it('lists a locked cloud host last and an available one first', () => {
    expect(resolveCreateAgentDeviceOptions(false, 'locked')).toEqual([
      'auto',
      'sandbox',
      'cloudHost',
    ]);
    expect(resolveCreateAgentDeviceOptions(true, 'available')).toEqual([
      'cloudHost',
      'auto',
      'local',
      'sandbox',
    ]);
  });
});

describe('stepCreateAgentDevice', () => {
  const web = resolveCreateAgentDeviceOptions(false, 'locked');

  it('moves down and up among the choosable rows', () => {
    expect(stepCreateAgentDevice('auto', 'ArrowDown', web, 'cloudHost')).toBe('sandbox');
    expect(stepCreateAgentDevice('sandbox', 'ArrowUp', web, 'cloudHost')).toBe('auto');
    expect(stepCreateAgentDevice('auto', 'ArrowRight', web, 'cloudHost')).toBe('sandbox');
    expect(stepCreateAgentDevice('sandbox', 'ArrowLeft', web, 'cloudHost')).toBe('auto');
  });

  it('skips the locked cloud host and wraps around', () => {
    expect(stepCreateAgentDevice('sandbox', 'ArrowDown', web, 'cloudHost')).toBe('auto');
    expect(stepCreateAgentDevice('auto', 'ArrowUp', web, 'cloudHost')).toBe('sandbox');
    expect(
      stepCreateAgentDevice(
        'sandbox',
        'ArrowDown',
        resolveCreateAgentDeviceOptions(true, 'locked'),
        'cloudHost',
      ),
    ).toBe('auto');
  });

  it('moves onto an available cloud host like any other row', () => {
    const open = resolveCreateAgentDeviceOptions(false, 'available');
    expect(stepCreateAgentDevice('auto', 'ArrowUp', open)).toBe('cloudHost');
    expect(stepCreateAgentDevice('cloudHost', 'ArrowDown', open)).toBe('auto');
  });

  it('ignores other keys', () => {
    expect(stepCreateAgentDevice('auto', 'Enter', web)).toBeUndefined();
  });
});

describe('createAgentDeviceAgencyConfig', () => {
  it('stores the target as picked, never `none`', () => {
    expect(createAgentDeviceAgencyConfig('sandbox')).toEqual({ executionTarget: 'sandbox' });
    expect(createAgentDeviceAgencyConfig('auto')).toEqual({ executionTarget: 'auto' });
  });

  it('pins local to this machine when its device id is known', () => {
    expect(createAgentDeviceAgencyConfig('local', 'dev-1')).toEqual({
      boundDeviceId: 'dev-1',
      executionTarget: 'local',
    });
    expect(createAgentDeviceAgencyConfig('local')).toEqual({ executionTarget: 'local' });
  });

  it('binds a provisioned cloud host as a device, and runs on auto without one', () => {
    expect(createAgentDeviceAgencyConfig('cloudHost', 'dev-cloud')).toEqual({
      boundDeviceId: 'dev-cloud',
      executionTarget: 'device',
    });
    expect(createAgentDeviceAgencyConfig('cloudHost')).toEqual({ executionTarget: 'auto' });
  });
});

describe('resolveCreatedAgentPath', () => {
  it('opens a new agent on its chat', () => {
    expect(resolveCreatedAgentPath('a1')).toBe('/agent/a1');
  });
});
