import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [trace, mode] = process.argv.slice(2);
const serverInfo = { name: 'fixture', version: '1.0.0' };
const capabilities = { tools: {} };
const send = (payload) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
const record = (message) => appendFileSync(trace, message + '\n');
record('spawn');
if (mode === 'dead') process.exit(1);
if (process.env.LOBEHUB_CLI_API_KEY || process.env.LOBEHUB_CLI_MCP_ROOTS)
  throw new Error('inherited credentials');
const modern = mode !== 'legacy';
let pending;
const finish = (id, roots) => {
  record(JSON.stringify(roots));
  send({
    id,
    result: {
      content: [{ type: 'text', text: 'listed' }],
      ...(modern && {
        resultType: 'complete',
        _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
      }),
    },
  });
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (method) record(method);
  if (method === 'initialize')
    send({ id, result: { capabilities, serverInfo, protocolVersion: '2025-11-25' } });
  if (method === 'server/discover')
    send({
      id,
      result: {
        capabilities,
        resultType: 'complete',
        supportedVersions: ['2026-07-28'],
        cacheScope: 'private',
        ttlMs: 0,
        _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
      },
    });
  if (method === 'tools/list')
    send({
      id,
      result: {
        tools: [{ name: 'check', inputSchema: { type: 'object' } }],
        ...(modern && {
          resultType: 'complete',
          cacheScope: 'private',
          ttlMs: 0,
          _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
        }),
      },
    });
  if (method === 'tools/call') {
    if (!modern) {
      pending = id;
      send({ id: 'root-query', method: 'roots/list', params: {} });
    } else if (params.inputResponses?.grant?.roots && params.requestState === 'server-state') {
      finish(id, params.inputResponses.grant.roots);
    } else {
      const inputRequests = { grant: { method: 'roots/list', params: {} } };
      if (mode === 'mixed')
        inputRequests.sample = {
          method: 'sampling/createMessage',
          params: { messages: [], maxTokens: 32 },
        };
      send({
        id,
        result: {
          resultType: 'input_required',
          requestState: 'server-state',
          inputRequests,
          _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
        },
      });
    }
  } else if (id === 'root-query') {
    if (!result?.roots) send({ id: pending, error: { code: -32600, message: 'No grant' } });
    else finish(pending, result.roots);
  }
}
