import { describe, expect, it } from 'vitest';

import { workspaceDevicesPath } from './workspaceDirectoryPath';

describe('workspaceDevicesPath', () => {
  it('lands on the workspace device page, where shared devices are listed', () => {
    expect(workspaceDevicesPath('platform-tech')).toBe('/platform-tech/settings/devices');
  });
});
