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
  it('allows a public http endpoint', () => {
    expect(canInstallMcpOnWeb([stdio, http('https://mcp.example.com/mcp')])).toBe(true);
  });

  it('allows a stdio package the Market hosts', () => {
    expect(canInstallMcpOnWeb([stdio], true)).toBe(true);
  });

  it('rejects a pure stdio package', () => {
    expect(canInstallMcpOnWeb([stdio])).toBe(false);
    expect(canInstallMcpOnWeb([stdio], false)).toBe(false);
  });

  it('rejects an http endpoint on localhost or a private network', () => {
    expect(canInstallMcpOnWeb([http('http://localhost:3000/mcp')])).toBe(false);
    expect(canInstallMcpOnWeb([http('http://127.0.0.1:8080/mcp')])).toBe(false);
    expect(canInstallMcpOnWeb([http('http://192.168.1.5/mcp')])).toBe(false);
  });

  it('rejects missing deployment options', () => {
    expect(canInstallMcpOnWeb(undefined)).toBe(false);
    expect(canInstallMcpOnWeb([])).toBe(false);
  });
});
