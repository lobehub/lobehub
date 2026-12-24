import { describeGatewayResponseFailure } from '@lobechat/device-gateway-client';
import { describe, expect, it } from 'vitest';

import { classifyCredentialCommandFailure } from './credentialCommandFailure';

/** What `invokeRpc` returns for a gateway HTTP failure. */
const http = (status: number, body: string) => {
  const failure = describeGatewayResponseFailure(status, body, 'RPC call', {
    deviceId: 'device-1',
  });
  return { error: failure.error, errorData: failure.data };
};

describe('classifyCredentialCommandFailure', () => {
  it.each([
    ['unmanaged', { error: 'This is not a managed device' }],
    ['outdated', { error: 'Unknown device RPC method: runManagedCredentialCommand' }],
    ['rejected', { error: 'Managed credential command unavailable' }],
    ['rejected', { error: 'Invalid managed command request' }],
    ['no_answer', http(504, '{"error":"TIMEOUT","success":false}')],
    ['no_answer', http(504, '')],
    ['offline', http(503, '{"error":"DEVICE_OFFLINE","success":false}')],
    ['offline', http(503, '')],
    [
      'no_cli',
      http(503, '{"error":"NO_CAPABLE_CONNECTION","clientKinds":["cli"],"channels":["desktop"]}'),
    ],
    ['offline', http(404, '{"error":"DEVICE_NOT_FOUND","success":false}')],
    ['unreachable', http(500, 'boom')],
    ['unreachable', {}],
  ] as const)('reads %s from %j', (reason, failure) => {
    expect(classifyCredentialCommandFailure(failure)).toBe(reason);
  });
});
