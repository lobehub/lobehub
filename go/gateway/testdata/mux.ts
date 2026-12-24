import assert from 'node:assert/strict';

const { GatewayMuxClient } = await import(
  process.cwd() + '/packages/agent-gateway-client/src/mux/GatewayMuxClient.ts'
);
const { issueLoopGatewayTicket } = await import(
  process.cwd() + '/apps/server/src/modules/AgentLoop/configuration.ts'
);
const mux = new GatewayMuxClient({
  autoReconnect: false,
  gatewayUrl: process.env.GATEWAY_URL,
  getToken: () =>
    issueLoopGatewayTicket('owner', {
      LOOP_ENABLED_USERS: ['owner'],
      LOOP_GATEWAY_JWT_SECRET: process.env.TEST_SECRET,
    }),
});
const op = mux.subscribe('op1');
const events: string[] = [];

let disconnected!: () => void;
const firstEvent = new Promise<void>((resolve) => (disconnected = resolve));
const finished = new Promise<string>((resolve, reject) => {
  op.on('error', reject);
  op.on('resume_complete', ({ pending }: { pending?: boolean }) => {
    if (pending) console.log('pending');
  });
  op.on('agent_event', (event: { operationId: string; type: string }) => {
    if (event.operationId !== 'op1') reject(new Error('unexpected operation'));
    events.push(event.type);
    if (event.type === 'stream_start') disconnected();
  });
  op.on('session_complete', ({ source }: { source: string }) => resolve(source));
});

await firstEvent;
mux.disconnect();
assert.equal(op.lastEventId, '1');
assert.equal(op.active, true);
console.log('disconnected');
assert.equal((await Bun.stdin.text()).trim(), 'resume');
await mux.connect();
assert.equal(await finished, 'agent_event');
assert.deepEqual(events, ['stream_start', 'stream_chunk', 'agent_runtime_end']);
assert.equal(op.lastEventId, '3');
assert.equal(op.active, false);
mux.disconnect();
console.log('completed');
