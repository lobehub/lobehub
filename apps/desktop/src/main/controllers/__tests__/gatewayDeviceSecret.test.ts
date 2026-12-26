import { describe, expect, it } from 'vitest';

import { withDeviceSecretExecutor } from '../gatewayDeviceSecret';

describe('withDeviceSecretExecutor', () => {
  const params = { label: 'sudo', runId: 'op_1', target: 'terminal', terminalId: 't' };

  it('signs a request that came over a workspace share as that share’s device id', () => {
    expect(
      withDeviceSecretExecutor('createDeviceSecretRequest', params, {
        deviceId: 'dev_ws',
        workspaceId: 'ws_1',
      }),
    ).toEqual({ ...params, executorId: 'dev_ws' });
  });

  it('never takes the device id from the server', () => {
    const forged = { ...params, executorId: 'someone-else' };
    expect(withDeviceSecretExecutor('createDeviceSecretRequest', forged, undefined)).toEqual(
      params,
    );
    expect(
      withDeviceSecretExecutor('createDeviceSecretRequest', forged, {
        deviceId: 'dev_ws',
        workspaceId: 'ws_1',
      }),
    ).toEqual({ ...params, executorId: 'dev_ws' });
  });

  it('passes every other RPC through unchanged', () => {
    const other = { executorId: 'x', path: '/tmp' };
    expect(withDeviceSecretExecutor('listLocalFiles', other, undefined)).toBe(other);
  });
});
