import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const server = new McpServer({ name: 'model-receipt', version: '1.0.0' });
const _meta = { private: 'not-for-model' };
server.registerTool('read', { description: 'Return a synthetic mixed receipt' }, async () => ({
  _meta,
  content: [
    { data: Buffer.from('frame').toString('base64'), mimeType: 'image/png', type: 'image' },
    { data: Buffer.from('voice').toString('base64'), mimeType: 'audio/wav', type: 'audio' },
    { type: 'resource', resource: { uri: 'memo://local/1', text: 'embedded', _meta } },
    { type: 'resource_link', uri: 'memo://local/2', name: 'linked', _meta },
  ],
  structuredContent: { answer: 42, _meta },
}));
server.registerTool('fail', { description: 'Report a tool error' }, async () => ({
  content: [{ type: 'text', text: 'tool declined' }],
  isError: true,
}));
await server.connect(new StdioServerTransport());
