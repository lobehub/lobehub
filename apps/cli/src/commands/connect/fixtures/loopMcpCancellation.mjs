import { appendFileSync } from 'node:fs';

import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const ledger = process.argv[2];
const server = new McpServer({ name: 'loop-mcp-cancel', version: '1.0.0' });
server.registerTool(
  'write',
  { description: 'Stay pending until explicitly cancelled' },
  async (ctx) => {
    const { id, signal } = ctx.mcpReq;
    appendFileSync(ledger, `started:${id}\n`);
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    appendFileSync(ledger, `cancelled:${id}\n`);
    return { content: [], isError: true };
  },
);
await server.connect(new StdioServerTransport());
