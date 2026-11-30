import { describe, expect, it } from 'vitest';

import { gatewayMismatch } from './gatewayGuard';

describe('gatewayMismatch', () => {
  it('refuses a gateway other than the one the server advertises', () => {
    expect(
      gatewayMismatch({
        advertisedGatewayUrl: 'http://localhost:8929',
        gatewayUrl: 'https://agent-gateway.lobehub.com',
        serverUrl: 'http://localhost:3010',
      }),
    ).toContain('export AGENT_GATEWAY_URL=http://localhost:8929');
  });

  it('treats loopback names, schemes with default ports and trailing slashes alike', () => {
    expect(
      gatewayMismatch({
        advertisedGatewayUrl: 'http://127.0.0.1:8929/',
        gatewayUrl: 'ws://localhost:8929',
        serverUrl: 'http://localhost:3010',
      }),
    ).toBeUndefined();
    expect(
      gatewayMismatch({
        advertisedGatewayUrl: 'https://agent-gateway.lobehub.com',
        gatewayUrl: 'wss://agent-gateway.lobehub.com:443',
        serverUrl: 'https://app.lobehub.com',
      }),
    ).toBeUndefined();
  });

  it('refuses dropping from TLS to plaintext on the same host and port', () => {
    expect(
      gatewayMismatch({
        advertisedGatewayUrl: 'https://agent-gateway.lobehub.com',
        gatewayUrl: 'http://agent-gateway.lobehub.com:443',
        serverUrl: 'https://app.lobehub.com',
      }),
    ).toBeDefined();
    expect(
      gatewayMismatch({
        advertisedGatewayUrl: 'https://agent-gateway.lobehub.com',
        gatewayUrl: 'ws://agent-gateway.lobehub.com:443',
        serverUrl: 'https://app.lobehub.com',
      }),
    ).toBeDefined();
  });

  it('refuses another local port', () => {
    expect(
      gatewayMismatch({
        advertisedGatewayUrl: 'http://localhost:8929',
        gatewayUrl: 'http://localhost:8930',
        serverUrl: 'http://localhost:3010',
      }),
    ).toBeDefined();
  });

  it('keeps a local server off a remote gateway when the server does not say', () => {
    expect(
      gatewayMismatch({
        gatewayUrl: 'https://agent-gateway.lobehub.com',
        serverUrl: 'http://localhost:3010',
      }),
    ).toContain('local agent gateway');
    expect(
      gatewayMismatch({ gatewayUrl: 'http://localhost:8929', serverUrl: 'http://localhost:3010' }),
    ).toBeUndefined();
    expect(
      gatewayMismatch({
        gatewayUrl: 'https://agent-gateway.lobehub.com',
        serverUrl: 'https://app.lobehub.com',
      }),
    ).toBeUndefined();
  });

  it('rejects a gateway URL that does not parse', () => {
    expect(gatewayMismatch({ gatewayUrl: 'nope', serverUrl: 'http://localhost:3010' })).toContain(
      'is not a URL',
    );
  });
});
