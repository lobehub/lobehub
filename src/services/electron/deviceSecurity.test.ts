import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { deviceSecurityService } from './deviceSecurity';

describe('deviceSecurityService', () => {
  // One for the whole file: the client keeps the bridge it found first.
  const invoke = vi.fn(async () => ({}));
  beforeAll(() => vi.stubGlobal('electronAPI', { invoke }));
  afterAll(() => vi.unstubAllGlobals());

  // The bridge forwards only the first argument of a call.
  it('should reach the main process with everything the master key calls need', async () => {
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

  it('should reach the main process with everything recovery needs', async () => {
    const own = { masterKeyId: 'id' } as any;
    const answer = { answer: 'sealed', requestId: 'request' };

    await deviceSecurityService.createRecoveryCode({ own, userId: 'ada' });
    expect(invoke).toHaveBeenLastCalledWith('deviceSecurity.createRecoveryCode', {
      own,
      userId: 'ada',
    });
    await deviceSecurityService.addPasskeyRecovery({ ...answer, own, userId: 'ada' });
    expect(invoke).toHaveBeenLastCalledWith('deviceSecurity.addPasskeyRecovery', {
      ...answer,
      own,
      userId: 'ada',
    });
    await deviceSecurityService.recoverMasterKey({ recovery: own, secret: answer, userId: 'ada' });
    expect(invoke).toHaveBeenLastCalledWith('deviceSecurity.recoverMasterKey', {
      recovery: own,
      secret: answer,
      userId: 'ada',
    });
  });
});
