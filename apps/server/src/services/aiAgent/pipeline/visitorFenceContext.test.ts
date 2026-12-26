import { describe, expect, it } from 'vitest';

import { applyVisitorFenceContext, toVisitorDeviceSystemInfo } from './visitorFenceContext';

const visitor = { agentId: 'agt_1', visitorUserId: 'visitor' };

describe('toVisitorDeviceSystemInfo', () => {
  it('names the visitor’s directory and none of the owner’s', () => {
    const info = toVisitorDeviceSystemInfo(
      {
        arch: 'x64',
        defaultShell: '/bin/bash',
        desktopPath: '/home/owner/Desktop',
        homePath: '/home/owner',
        hostname: 'owner-machine',
        platform: 'linux',
        userDataPath: '/home/owner/.lobehub',
      },
      visitor,
    );

    expect(info).toEqual({
      arch: 'x64',
      defaultShell: '/bin/bash',
      homePath: '/home/owner/share-visitors/agt_1/visitor',
      platform: 'linux',
      workingDirectory: '/home/owner/share-visitors/agt_1/visitor',
    });
  });

  it('leaves the directory to the device while it is waking', () => {
    expect(toVisitorDeviceSystemInfo({}, visitor)).toEqual({});
  });
});

describe('applyVisitorFenceContext', () => {
  const localSystem = () =>
    ({
      'lobe-local-system': {
        api: [],
        identifier: 'lobe-local-system',
        meta: {},
        systemRole: 'Local tools.',
      },
    }) as any;

  it('tells the model which directories it can reach', () => {
    const manifestMap = localSystem();
    applyVisitorFenceContext(
      { manifestMap },
      { visitorFence: { deviceId: 'device-1', sharedPaths: ['/home/owner/live2d'] } },
    );

    const { systemRole } = manifestMap['lobe-local-system'];
    expect(systemRole).toContain('Local tools.');
    expect(systemRole).toContain('  - /home/owner/live2d');
  });

  it('changes nothing for a run without a fence', () => {
    const manifestMap = localSystem();
    applyVisitorFenceContext({ manifestMap }, {});
    expect(manifestMap).toEqual(localSystem());
  });
});
