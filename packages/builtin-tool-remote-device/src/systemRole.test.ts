import { describe, expect, it } from 'vitest';

import { generateSystemPrompt } from './systemRole';

describe('generateSystemPrompt', () => {
  it('lists a sleeping managed cloud device as an online cloud device', () => {
    const prompt = generateSystemPrompt([
      {
        deviceId: 'c1',
        hostname: 'cloud-host',
        lastSeen: '2026-01-01T00:00:00.000Z',
        managed: true,
        online: false,
        platform: 'linux',
      },
      {
        deviceId: 'd1',
        hostname: 'offline-desktop',
        lastSeen: '2026-01-01T00:00:00.000Z',
        online: false,
        platform: 'darwin',
      },
    ]);

    expect(prompt).toContain('<device id="c1" name="cloud-host" os="linux" kind="cloud" />');
    expect(prompt).not.toContain('offline-desktop');
    expect(prompt).not.toContain('No devices are currently online');
    expect(prompt).toContain('<managed_cloud_device_environment>');
    expect(prompt).toContain('~/.local/share/fonts/');
    expect(prompt).toContain('fc-cache -f');
    expect(prompt).toContain('agent-browser');
  });

  it('omits managed cloud device environment guidance when no managed device is present', () => {
    const desktopPrompt = generateSystemPrompt([
      {
        deviceId: 'd1',
        hostname: 'my-mac',
        lastSeen: '2026-01-01T00:00:00.000Z',
        online: true,
        platform: 'darwin',
      },
    ]);

    expect(desktopPrompt).not.toContain('<managed_cloud_device_environment>');
    expect(generateSystemPrompt([])).not.toContain('<managed_cloud_device_environment>');
  });

  it("labels the user's own devices and colleagues' public devices by owner", () => {
    const base = { lastSeen: '2026-01-01T00:00:00.000Z', online: true, platform: 'darwin' };
    const prompt = generateSystemPrompt([
      { ...base, deviceId: 'm1', hostname: 'my-mbp', ownedByCaller: true, scope: 'workspace' },
      {
        ...base,
        deviceId: 't1',
        hostname: 'tj-m5',
        ownedByCaller: false,
        ownerName: 'TJ',
        scope: 'workspace',
      },
      { ...base, deviceId: 'x1', hostname: 'anon', ownedByCaller: false, scope: 'workspace' },
      {
        ...base,
        deviceId: 'y1',
        hostname: 'named-you',
        ownedByCaller: false,
        ownerName: 'you',
        scope: 'workspace',
      },
      { ...base, deviceId: 'l1', hostname: 'legacy' },
    ]);

    expect(prompt).toContain('id="m1" name="my-mbp" os="darwin" scope="workspace" owner="you"');
    expect(prompt).toContain(
      'id="t1" name="tj-m5" os="darwin" scope="workspace" owner="member" owner-name="TJ"',
    );
    expect(prompt).toContain('id="x1" name="anon" os="darwin" scope="workspace" owner="member" ');
    // A member named "you" never reads as the user's own device.
    expect(prompt).toContain('scope="workspace" owner="member" owner-name="you"');
    expect(prompt).toMatch(/id="l1" name="legacy" os="darwin" last-seen="[^"]+" \/>/);
    expect(prompt).toContain('match ONLY devices with `owner="you"`');
  });
});
