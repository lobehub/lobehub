import { describe, expect, it } from 'vitest';

import { CLI_CONNECTORS, getCliConnectorById, getFeishuCliConnectionState } from './cliConnectors';
import { COMPOSIO_APP_TYPES } from './composio';
import { LOBEHUB_SKILL_PROVIDERS } from './lobehubSkill';
import { OFFICIAL_MCP_SERVERS } from './officialMcp';

describe('CLI_CONNECTORS', () => {
  it('lists Feishu as a CLI connector', () => {
    expect(getCliConnectorById('feishu')).toMatchObject({
      author: 'Feishu',
      category: 'productivity',
      identifier: 'feishu',
      label: 'Feishu',
    });
    expect(getCliConnectorById('feishu')?.icon).toContain('feishu.cn');
    expect(getCliConnectorById('notion')).toBeUndefined();
  });

  // The connected row is matched by identifier alone, so a CLI connector must
  // not share one with any catalog that connects the same id another way.
  it('does not collide with the LobeHub, Composio or official MCP catalogs', () => {
    const taken = new Set([
      ...LOBEHUB_SKILL_PROVIDERS.map((provider) => provider.id),
      ...COMPOSIO_APP_TYPES.map((app) => app.identifier),
      ...OFFICIAL_MCP_SERVERS.map((server) => server.identifier),
    ]);
    expect(CLI_CONNECTORS.filter((connector) => taken.has(connector.identifier))).toEqual([]);
  });

  it('has unique identifiers', () => {
    const ids = CLI_CONNECTORS.map((connector) => connector.identifier);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('getFeishuCliConnectionState', () => {
  const app = { feishuCli: { appId: 'cli_x', brand: 'feishu' } };

  it('is none without a row or without a created app', () => {
    expect(getFeishuCliConnectionState(undefined)).toBe('none');
    expect(getFeishuCliConnectionState(null)).toBe('none');
    expect(getFeishuCliConnectionState({ metadata: {}, status: 'disconnected' })).toBe('none');
    expect(getFeishuCliConnectionState({ metadata: null, status: 'error' })).toBe('none');
  });

  it('is pending once the app exists but is not authorized', () => {
    expect(getFeishuCliConnectionState({ metadata: app, status: 'disconnected' })).toBe('pending');
  });

  it('is connected when the row is connected', () => {
    expect(getFeishuCliConnectionState({ metadata: app, status: 'connected' })).toBe('connected');
  });

  it('is expired when Feishu refused the stored grant', () => {
    expect(getFeishuCliConnectionState({ metadata: app, status: 'error' })).toBe('expired');
  });
});
