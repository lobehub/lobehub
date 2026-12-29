import assert from 'node:assert/strict';

const { GatewayClient } = await import(
  process.cwd() + '/packages/device-gateway-client/src/client.ts'
);
const client = new GatewayClient({
  autoReconnect: false,
  deviceId: 'laptop',
  gatewayUrl: process.env.GATEWAY,
  token: process.env.TICKET,
  tokenType: 'jwt',
  userId: 'alice',
});
const reply = new Promise<void>((resolve, reject) => {
  client.on('connected', () => console.log('online'));
  client.on('auth_failed', reject);
  client.on('tool_call_request', (call) => {
    assert.equal(call.toolCall.apiName, 'query');
    assert.equal(call.operationId, 'op');
    assert.equal(call.completion.toolCallId, 'tool');
    client.sendToolCallResponse({
      requestId: call.requestId,
      result: { success: true, content: 'product-client' },
    });
    resolve();
  });
});
await client.connect();
await reply;
for await (const _ of process.stdin) break;
await client.disconnect();
