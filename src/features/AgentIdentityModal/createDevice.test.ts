import { describe, expect, it } from 'vitest';

import {
  createAgentDeviceAgencyConfig,
  resolveCreateAgentDeviceOptions,
  resolveCreatedAgentPath,
  stepCreateAgentDevice,
} from './createDevice';

describe('resolveCreateAgentDeviceOptions', () => {
  it('leads with chat-only, ends with the coming cloud host, and never offers this computer on the web', () => {
    expect(resolveCreateAgentDeviceOptions(false)).toEqual(['none', 'sandbox', 'cloudHost']);
  });

  it('offers this computer on the desktop app', () => {
    expect(resolveCreateAgentDeviceOptions(true)).toEqual([
      'none',
      'local',
      'sandbox',
      'cloudHost',
    ]);
  });
});

describe('stepCreateAgentDevice', () => {
  const web = resolveCreateAgentDeviceOptions(false);

  it('moves down and up among the choosable rows', () => {
    expect(stepCreateAgentDevice('none', 'ArrowDown', web)).toBe('sandbox');
    expect(stepCreateAgentDevice('sandbox', 'ArrowUp', web)).toBe('none');
    expect(stepCreateAgentDevice('none', 'ArrowRight', web)).toBe('sandbox');
    expect(stepCreateAgentDevice('sandbox', 'ArrowLeft', web)).toBe('none');
  });

  it('skips the coming-soon cloud host and wraps around', () => {
    expect(stepCreateAgentDevice('sandbox', 'ArrowDown', web)).toBe('none');
    expect(stepCreateAgentDevice('none', 'ArrowUp', web)).toBe('sandbox');
    expect(
      stepCreateAgentDevice('sandbox', 'ArrowDown', resolveCreateAgentDeviceOptions(true)),
    ).toBe('none');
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
});

describe('resolveCreatedAgentPath', () => {
  it('opens an agent that can run on its chat and a chat-only one on its profile', () => {
    expect(resolveCreatedAgentPath('a1', 'sandbox')).toBe('/agent/a1');
    expect(resolveCreatedAgentPath('a1', 'local')).toBe('/agent/a1');
    expect(resolveCreatedAgentPath('a1', 'none')).toBe('/agent/a1/profile');
  });
});
