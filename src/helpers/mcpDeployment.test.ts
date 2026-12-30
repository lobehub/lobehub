import { describe, expect, it } from 'vitest';

import { canInstallMcpOnWeb, pickMcpDeploymentOptions } from './mcpDeployment';

const stdio = { connection: { command: 'npx', type: 'stdio' } };
const http = (url: string) => ({ connection: { type: 'http', url } });

describe('pickMcpDeploymentOptions', () => {
  it('prefers a typed http option over an untyped url option', () => {
    const typed = http('https://typed.example.com/mcp');
    const untyped = { connection: { url: 'https://untyped.example.com/mcp' } };

    expect(pickMcpDeploymentOptions([untyped, typed]).httpOption).toBe(typed);
  });

  it('treats an option with neither type nor url as stdio', () => {
    const bare = { connection: {} };

    expect(pickMcpDeploymentOptions([bare]).stdioOption).toBe(bare);
  });

  it('only counts a cloud endpoint for a stdio package', () => {
    expect(pickMcpDeploymentOptions([stdio], true).hasCloudEndpoint).toBe(true);
    expect(pickMcpDeploymentOptions([http('https://a.com/mcp')], true).hasCloudEndpoint).toBe(
      false,
    );
  });
});

describe('canInstallMcpOnWeb', () => {
  const gateway = { deviceGatewayConfigured: true };
  const noGateway = { deviceGatewayConfigured: false };
  const privateUrls = [
    'http://localhost:3000/mcp',
    'http://127.0.0.1:8080/mcp',
    'http://192.168.1.5/mcp',
  ];

  it('allows a public http endpoint', () => {
    expect(canInstallMcpOnWeb([stdio, http('https://mcp.example.com/mcp')], false, gateway)).toBe(
      true,
    );
  });

  it('allows a stdio package the Market hosts', () => {
    expect(canInstallMcpOnWeb([stdio], true, gateway)).toBe(true);
  });

  it('rejects a pure stdio package, with or without a device gateway', () => {
    expect(canInstallMcpOnWeb([stdio], undefined, gateway)).toBe(false);
    expect(canInstallMcpOnWeb([stdio], false, noGateway)).toBe(false);
  });

  it('treats a private-network http endpoint as local-only when a device gateway routes it', () => {
    for (const url of privateUrls) {
      expect(canInstallMcpOnWeb([http(url)], false, gateway)).toBe(false);
    }
  });

  it('allows a private-network http endpoint without a device gateway (self-hosted on that LAN)', () => {
    for (const url of privateUrls) {
      expect(canInstallMcpOnWeb([http(url)], false, noGateway)).toBe(true);
    }
  });

  it('rejects missing deployment options', () => {
    expect(canInstallMcpOnWeb(undefined, false, noGateway)).toBe(false);
    expect(canInstallMcpOnWeb([], false, noGateway)).toBe(false);
  });
});
