import { describe, expect, it } from 'vitest';

import { isLanHost, isLocalNetworkDenial } from '../localNetworkDenial';

describe('isLanHost', () => {
  it.each([
    ['10.0.0.85', true],
    ['172.16.4.2', true],
    ['172.31.255.1', true],
    ['192.168.1.20', true],
    ['169.254.10.1', true],
    ['[fe80::1]', true],
    ['[fd12:3456::1]', true],
    ['studio.local', true],
    ['172.32.0.1', false],
    ['8.8.8.8', false],
    ['127.0.0.1', false],
    ['localhost', false],
    ['[::1]', false],
    ['app.lobehub.com', false],
  ])('%s → %s', (host, expected) => {
    expect(isLanHost(host)).toBe(expected);
  });
});

describe('isLocalNetworkDenial', () => {
  it('reads an unreachable LAN address on macOS as Local Network privacy', () => {
    expect(
      isLocalNetworkDenial('net::ERR_ADDRESS_UNREACHABLE', 'http://10.0.0.85:3060/trpc', 'darwin'),
    ).toBe(true);
    expect(
      isLocalNetworkDenial(
        'connect EHOSTUNREACH 192.168.1.4:8791',
        'ws://192.168.1.4:8791',
        'darwin',
      ),
    ).toBe(true);
  });

  it('leaves other failures, public hosts and other platforms alone', () => {
    expect(isLocalNetworkDenial('net::ERR_CONNECTION_REFUSED', 'http://10.0.0.85', 'darwin')).toBe(
      false,
    );
    expect(
      isLocalNetworkDenial('net::ERR_ADDRESS_UNREACHABLE', 'https://app.lobehub.com', 'darwin'),
    ).toBe(false);
    expect(isLocalNetworkDenial('net::ERR_ADDRESS_UNREACHABLE', 'http://10.0.0.85', 'win32')).toBe(
      false,
    );
    expect(isLocalNetworkDenial('net::ERR_ADDRESS_UNREACHABLE', undefined, 'darwin')).toBe(false);
    expect(isLocalNetworkDenial('net::ERR_ADDRESS_UNREACHABLE', 'not a url', 'darwin')).toBe(false);
  });
});
