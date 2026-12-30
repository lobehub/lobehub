import { appendFileSync } from 'node:fs';

import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const trace = process.argv[2];
if (trace) {
  appendFileSync(trace, 'spawn\n');
  // Synchronous, so that the trace keeps the order of arrival and holds a
  // message before the SDK, which listens after this, can answer it.
  process.stdin.on('data', (chunk) => appendFileSync(trace, chunk));
}
const server = new McpServer({ name: 'legacy-stdio-fixture', version: '1.0.0' });
server.registerTool('echo', { description: 'Return a stdio acceptance marker' }, async () => ({
  content: [{ type: 'text', text: 'Stdio MCP tool succeeded' }],
}));
await server.connect(new StdioServerTransport());
