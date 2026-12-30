import { describe, expect, it } from 'vitest';

import { genServerConfig, isMcpWebInstallable } from './utils';

describe('isMcpWebInstallable', () => {
  it('returns true for remote HTTP deployments', () => {
    expect(
      isMcpWebInstallable({
        deploymentOptions: [
          { connection: { type: 'http', url: 'https://mcp.context7.com/mcp' } } as any,
        ],
      }),
    ).toBe(true);
  });

  it('returns true for untyped deployments with a remote URL', () => {
    expect(
      isMcpWebInstallable({
        deploymentOptions: [{ connection: { url: 'https://mcp.example.com/sse' } } as any],
      }),
    ).toBe(true);
  });

  it('returns false for loopback or private-network HTTP deployments', () => {
    expect(
      isMcpWebInstallable({
        deploymentOptions: [
          { connection: { type: 'http', url: 'http://localhost:3000/mcp' } } as any,
          { connection: { type: 'http', url: 'http://127.0.0.1:8080/mcp' } } as any,
          { connection: { type: 'http', url: 'http://192.168.1.10/mcp' } } as any,
        ],
      }),
    ).toBe(false);
  });

  it('returns true for stdio deployments backed by a cloud endpoint', () => {
    expect(
      isMcpWebInstallable({
        deploymentOptions: [{ connection: { command: 'npx', type: 'stdio' } } as any],
        haveCloudEndpoint: true,
      }),
    ).toBe(true);
  });

  it('returns false for stdio-only deployments without a cloud endpoint', () => {
    expect(
      isMcpWebInstallable({
        deploymentOptions: [{ connection: { command: 'npx', type: 'stdio' } } as any],
        haveCloudEndpoint: false,
      }),
    ).toBe(false);
  });

  it('returns false when deploymentOptions is empty', () => {
    expect(
      isMcpWebInstallable({
        deploymentOptions: [],
        haveCloudEndpoint: true,
      }),
    ).toBe(false);
  });
});

describe('genServerConfig', () => {
  it('should generate HTTP MCP server config with url', () => {
    const result = genServerConfig('context7', {
      type: 'http',
      url: 'https://mcp.context7.com/mcp',
    } as any);

    const config = JSON.parse(result);

    expect(config).toEqual({
      mcpServers: {
        context7: {
          url: 'https://mcp.context7.com/mcp',
        },
      },
    });
  });

  it('should generate stdio MCP server config with command and args', () => {
    const result = genServerConfig('github', {
      args: ['-y', '@modelcontextprotocol/server-github'],
      command: 'npx',
      type: 'stdio',
    } as any);

    const config = JSON.parse(result);

    expect(config).toEqual({
      mcpServers: {
        github: {
          args: ['-y', '@modelcontextprotocol/server-github'],
          command: 'npx',
        },
      },
    });
  });

  it('should handle empty connection config', () => {
    const result = genServerConfig('test-plugin', {} as any);

    const config = JSON.parse(result);

    expect(config).toEqual({
      mcpServers: {
        'test-plugin': {
          args: [],
          command: {},
        },
      },
    });
  });

  it('should handle undefined connection', () => {
    const result = genServerConfig('test-plugin', undefined);

    const config = JSON.parse(result);

    expect(config).toEqual({
      mcpServers: {
        'test-plugin': {
          args: [],
          command: {},
        },
      },
    });
  });

  it('should prioritize url over command/args when both exist', () => {
    const result = genServerConfig('hybrid', {
      args: ['arg1'],
      command: 'cmd',
      type: 'http',
      url: 'https://example.com/mcp',
    } as any);

    const config = JSON.parse(result);

    // Should only include url, not command/args
    expect(config).toEqual({
      mcpServers: {
        hybrid: {
          url: 'https://example.com/mcp',
        },
      },
    });
  });
});
