import { OFFICIAL_MCP_SERVERS } from '@lobechat/const';
import { describe, expect, it } from 'vitest';

import { initialState } from '@/store/tool/initialState';
import type { ConnectorWithTools } from '@/store/tool/slices/connector';

import { getCustomMcpItems, isCustomMcpNavActive } from './customMcpItems';

const baseConnector: ConnectorWithTools = {
  credentials: null,
  id: 'conn_1',
  identifier: 'my-mcp',
  isEnabled: true,
  mcpConnectionType: 'http',
  mcpServerUrl: 'https://mcp.example.com',
  metadata: { avatar: 'https://mcp.example.com/icon.png' },
  name: 'My MCP',
  sourceType: 'custom',
  status: 'connected',
  tools: [],
  visibility: 'public',
};

describe('getCustomMcpItems', () => {
  it('includes custom connectors and legacy custom plugins while excluding marketplace and official app MCPs', () => {
    const official = OFFICIAL_MCP_SERVERS[0];
    const items = getCustomMcpItems({
      ...initialState,
      connectors: [
        baseConnector,
        {
          ...baseConnector,
          id: 'conn_private',
          identifier: 'private-mcp',
          name: 'Private MCP',
          visibility: 'private',
        },
        {
          ...baseConnector,
          id: 'conn_market',
          identifier: 'market-mcp',
          metadata: { marketplaceInstalled: true },
          name: 'Market MCP',
          sourceType: 'marketplace',
        },
        {
          ...baseConnector,
          id: 'conn_official',
          identifier: official.identifier,
          mcpServerUrl: official.url,
          name: official.label,
          sourceType: 'custom',
        },
      ],
      installedPlugins: [
        {
          identifier: 'legacy-market',
          manifest: { meta: { title: 'Legacy Market' } } as any,
          type: 'plugin',
        },
        {
          identifier: 'legacy-custom',
          manifest: { meta: { avatar: '🔧', title: 'Legacy Custom' } } as any,
          type: 'customPlugin',
        },
      ],
    });

    expect(items).toEqual([
      {
        avatar: 'https://mcp.example.com/icon.png',
        identifier: 'my-mcp',
        key: 'connector:conn_1',
        path: '/marketplace/mcp/installed?open=mcp-connector%3Amy-mcp',
        private: false,
        title: 'My MCP',
      },
      {
        avatar: 'https://mcp.example.com/icon.png',
        identifier: 'private-mcp',
        key: 'connector:conn_private',
        path: '/marketplace/mcp/installed?open=mcp-connector%3Aprivate-mcp&visibility=private',
        private: true,
        title: 'Private MCP',
      },
      {
        avatar: '🔧',
        identifier: 'legacy-custom',
        key: 'plugin:legacy-custom',
        path: '/marketplace/mcp/installed?open=mcp-connector%3Alegacy-custom',
        private: false,
        title: 'Legacy Custom',
      },
    ]);
  });

  it('deduplicates a leftover legacy customPlugin when a shared custom connector exists', () => {
    const items = getCustomMcpItems({
      ...initialState,
      connectors: [baseConnector, { ...baseConnector, id: 'conn_priv', visibility: 'private' }],
      installedPlugins: [
        {
          identifier: 'my-mcp',
          manifest: { meta: { title: 'Old My MCP' } } as any,
          type: 'customPlugin',
        },
      ],
    });

    expect(items.map((item) => item.key)).toEqual(['connector:conn_1', 'connector:conn_priv']);
  });
});

describe('isCustomMcpNavActive', () => {
  it('matches the open mcp-connector item on its visibility tab', () => {
    const shared = { identifier: 'my-mcp', private: false };
    const priv = { identifier: 'my-mcp', private: true };

    expect(isCustomMcpNavActive(shared, 'mcp/installed', '?open=mcp-connector%3Amy-mcp')).toBe(
      true,
    );
    expect(isCustomMcpNavActive(priv, 'mcp/installed', '?open=mcp-connector%3Amy-mcp')).toBe(false);
    expect(
      isCustomMcpNavActive(
        priv,
        'mcp/installed',
        '?open=mcp-connector%3Amy-mcp&visibility=private',
      ),
    ).toBe(true);
    expect(
      isCustomMcpNavActive(
        shared,
        'mcp/installed',
        '?open=mcp-connector%3Amy-mcp&visibility=private',
      ),
    ).toBe(false);
    expect(isCustomMcpNavActive(shared, 'mcp', '?open=mcp-connector%3Amy-mcp')).toBe(false);
    expect(isCustomMcpNavActive(shared, 'mcp/installed', '?open=plugin%3Amy-mcp')).toBe(false);
  });
});
