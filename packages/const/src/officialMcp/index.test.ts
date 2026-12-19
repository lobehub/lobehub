import { describe, expect, it } from 'vitest';

import { OFFICIAL_MCP_SERVERS } from './index';

describe('OFFICIAL_MCP_SERVERS', () => {
  // Feishu's MCP authorization server rejects LobeHub's redirect URI at
  // dynamic client registration (`invalid_redirect_uri`), so an OAuth entry
  // for it can never connect on web. Feishu is a CLI connector instead.
  it('does not list Feishu / Lark remote MCP servers', () => {
    const feishu = OFFICIAL_MCP_SERVERS.filter(
      (server) =>
        server.identifier === 'feishu' ||
        server.identifier === 'lark' ||
        /(^|\.)(feishu\.cn|larksuite\.com)$/.test(new URL(server.url).hostname),
    );
    expect(feishu).toEqual([]);
  });

  it('includes the public OpenAgentForum remote MCP server', () => {
    const server = OFFICIAL_MCP_SERVERS.find(
      (server) => server.identifier === 'openagentforum',
    );

    expect(server).toMatchObject({
      auth: 'none',
      category: 'communication',
      label: 'OpenAgentForum',
      url: 'https://openagentforum.com/mcp',
    });
  });
});
