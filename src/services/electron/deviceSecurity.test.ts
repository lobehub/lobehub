import { afterEach, describe, expect, it, vi } from 'vitest';

import { deviceSecurityService } from './deviceSecurity';

describe('deviceSecurityService', () => {
  afterEach(() => vi.unstubAllGlobals());

  // The bridge forwards only the first argument of a call.
  it('should reach the main process with everything the master key calls need', async () => {
    const invoke = vi.fn(async () => ({}));
    vi.stubGlobal('electronAPI', { invoke });
    const share = { masterKeyId: 'id' } as any;
    const device = { publicKey: 'laptop' } as any;

    await deviceSecurityService.checkMasterKey('ada', share);
    expect(invoke).toHaveBeenLastCalledWith('deviceSecurity.checkMasterKey', {
      share,
      userId: 'ada',
    });
    await deviceSecurityService.shareMasterKey('ada', share, device);
    expect(invoke).toHaveBeenLastCalledWith('deviceSecurity.shareMasterKey', {
      device,
      own: share,
      userId: 'ada',
    });
  });
});
