import { describe, expect, it } from 'vitest';

import {
  createAgentDeviceAgencyConfig,
  resolveCreateAgentDeviceOptions,
  resolveCreatedAgentPath,
  stepCreateAgentDevice,
} from './createDevice';

describe('resolveCreateAgentDeviceOptions', () => {
  it('leads with chat-only, lists no cloud host by default, and never offers this computer on the web', () => {
    expect(resolveCreateAgentDeviceOptions(false)).toEqual(['none', 'sandbox']);
    expect(resolveCreateAgentDeviceOptions(false, 'hidden')).toEqual(['none', 'sandbox']);
  });

  it('offers this computer on the desktop app', () => {
    expect(resolveCreateAgentDeviceOptions(true)).toEqual(['none', 'local', 'sandbox']);
  });

  it('lists a locked cloud host last and an available one first', () => {
    expect(resolveCreateAgentDeviceOptions(false, 'locked')).toEqual([
      'none',
      'sandbox',
      'cloudHost',
    ]);
    expect(resolveCreateAgentDeviceOptions(true, 'available')).toEqual([
      'cloudHost',
      'none',
      'local',
      'sandbox',
    ]);
  });
});

describe('stepCreateAgentDevice', () => {
  const web = resolveCreateAgentDeviceOptions(false, 'locked');

  it('moves down and up among the choosable rows', () => {
    expect(stepCreateAgentDevice('none', 'ArrowDown', web, 'cloudHost')).toBe('sandbox');
    expect(stepCreateAgentDevice('sandbox', 'ArrowUp', web, 'cloudHost')).toBe('none');
    expect(stepCreateAgentDevice('none', 'ArrowRight', web, 'cloudHost')).toBe('sandbox');
    expect(stepCreateAgentDevice('sandbox', 'ArrowLeft', web, 'cloudHost')).toBe('none');
  });

  it('skips the locked cloud host and wraps around', () => {
    expect(stepCreateAgentDevice('sandbox', 'ArrowDown', web, 'cloudHost')).toBe('none');
    expect(stepCreateAgentDevice('none', 'ArrowUp', web, 'cloudHost')).toBe('sandbox');
    expect(
      stepCreateAgentDevice(
        'sandbox',
        'ArrowDown',
        resolveCreateAgentDeviceOptions(true, 'locked'),
        'cloudHost',
      ),
    ).toBe('none');
  });

  it('moves onto an available cloud host like any other row', () => {
    const open = resolveCreateAgentDeviceOptions(false, 'available');
    expect(stepCreateAgentDevice('none', 'ArrowUp', open)).toBe('cloudHost');
    expect(stepCreateAgentDevice('cloudHost', 'ArrowDown', open)).toBe('none');
  });

  it('ignores other keys', () => {
    expect(stepCreateAgentDevice('none', 'Enter', web)).toBeUndefined();
  });
});

describe('createAgentDeviceAgencyConfig', () => {
  it('stores the target as picked', () => {
    expect(createAgentDeviceAgencyConfig('sandbox')).toEqual({ executionTarget: 'sandbox' });
    expect(createAgentDeviceAgencyConfig('none')).toEqual({ executionTarget: 'none' });
  });

  it('pins local to this machine when its device id is known', () => {
    expect(createAgentDeviceAgencyConfig('local', 'dev-1')).toEqual({
      boundDeviceId: 'dev-1',
      executionTarget: 'local',
    });
    expect(createAgentDeviceAgencyConfig('local')).toEqual({ executionTarget: 'local' });
  });

  it('binds a provisioned cloud host as a device, and stays chat-only without one', () => {
    expect(createAgentDeviceAgencyConfig('cloudHost', 'dev-cloud')).toEqual({
      boundDeviceId: 'dev-cloud',
      executionTarget: 'device',
    });
    expect(createAgentDeviceAgencyConfig('cloudHost')).toEqual({ executionTarget: 'none' });
  });
});

describe('resolveCreatedAgentPath', () => {
  it('opens an agent that can run on its chat and a chat-only one on its profile', () => {
    expect(resolveCreatedAgentPath('a1', 'sandbox')).toBe('/agent/a1');
    expect(resolveCreatedAgentPath('a1', 'local')).toBe('/agent/a1');
    expect(resolveCreatedAgentPath('a1', 'cloudHost')).toBe('/agent/a1');
    expect(resolveCreatedAgentPath('a1', 'none')).toBe('/agent/a1/profile');
  });
});
