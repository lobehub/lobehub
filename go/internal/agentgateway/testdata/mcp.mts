import { once } from 'node:events';
import { createInterface } from 'node:readline';

const src = process.cwd();
const { GatewayClient } = await import(src + '/packages/device-gateway-client/src/client.ts');
const { bindGatewayClientHandlers } = await import(
  src + '/apps/cli/src/commands/connect/handlers.ts'
);
const { disposeDeviceMcp } = await import(src + '/apps/cli/src/device/mcp.ts');

const gatewayUrl = process.env.TEST_GATEWAY!;
const serverUrl = process.env.TEST_HOST!;
const workspaceId = process.env.TEST_WORKSPACE || undefined;
const auth = () => ({ serverUrl, token: 'fixture', tokenType: 'apiKey', userId: 'owner' });
const client = new GatewayClient({
  autoReconnect: false,
  channel: 'cli',
  deviceId: 'test',
  gatewayUrl,
  serverUrl,
  // A Go gateway takes a ticket of the server, a Worker the login itself.
  token: process.env.TEST_LOGIN || process.env.TEST_TICKET!,
  tokenType: 'jwt',
  tunnel: false,
  userId: 'owner',
  workspaceId,
});
// `lh connect` does not declare tickets for MCP calls yet. This is a client that does.
const declare = client.setCapabilities.bind(client);
client.setCapabilities = (capabilities) =>
  declare({ ...capabilities, loopMcpV1: true, toolCallCancelV1: true });
let requests = 0;
let finished = 0;
let errors = 0;
bindGatewayClientHandlers(
  client,
  {
    activity: { begin: () => () => finished++ },
    error: () => errors++,
    getAuth: auth,
    getToolAuth: auth,
    info: () => {},
    maintenance: { run: (task: () => Promise<void>) => task() },
    recordRequest: () => requests++,
    work: { keepFor: () => {}, run: (_kind: string, task: () => Promise<void>) => task() },
  },
  workspaceId,
);

async function connect() {
  const ready = once(client, 'connected');
  await client.connect();
  await ready;
  console.log('online');
}

await connect();
for await (const instruction of createInterface({ input: process.stdin })) {
  if (instruction === 'reconnect') {
    await client.disconnect();
    await connect();
  } else if (instruction === 'verify') {
    const deadline = Date.now() + 2000;
    while (finished < requests && Date.now() < deadline) await Bun.sleep(10);
    console.log(JSON.stringify({ requests, finished, errors }));
    break;
  } else throw new Error('Unknown test instruction');
}
await client.disconnect();
await disposeDeviceMcp();
// The Worker never answers the close of a device, so `lh connect` ends itself.
if (process.env.TEST_LOGIN) process.exit(0);
