import { describe, expect, it } from 'vitest';

import {
  createAgentDeviceAgencyConfig,
  resolveCreateAgentDeviceOptions,
  resolveCreatedAgentPath,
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
