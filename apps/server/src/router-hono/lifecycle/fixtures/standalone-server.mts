// Process fixture for lifecycle.process.test.ts; never imported by the application.
import { EventEmitter } from 'node:events';

import { Hono } from 'hono';
import { streamText } from 'hono/streaming';

import { afterResponse, requestScope } from '../../../utils/requestScope';
import { startStandalone } from '../../startStandalone';

const [drainDelayMs, timeoutMs, port] = process.argv.slice(2).map(Number);

const finishers = new Set<() => void>();
process.on('message', (message) => {
  if (message !== 'finish') return;
  for (const finish of finishers) finish();
  finishers.clear();
});

const app = new Hono()
  .use('*', requestScope())
  .get('/webapi/document/events', (c) =>
    streamText(c, async (stream) => {
      await stream.write('data: subscribed\n\n');
      await new Promise<void>((resolve) => stream.onAbort(resolve));
    }),
  )
  .get('/stream', (c) => {
    afterResponse(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      console.info('[fixture] pending after() work finished');
    });
    return streamText(c, async (stream) => {
      await stream.write('data: open\n\n');
      await new Promise<void>((resolve) => finishers.add(resolve));
      await stream.write('data: complete\n\n');
    });
  })
  .get('/uncaught', (c) => {
    // What a driver does when its connection drops and nothing listens for 'error'.
    setImmediate(() => new EventEmitter().emit('error', new Error('connection dropped')));
    return c.text('uncaught');
  })
  .get('/unhandled', (c) => {
    void Promise.reject(new Error('nobody awaited this'));
    return c.text('unhandled');
  })
  .all('*', (c) => c.text('ok'));

// Calls back like the real one: a request on the application's port needs it to finish.
const internalApp = new Hono().all('*', (c) => c.text('internal'));

const { internalServer, lifecycle, server } = await startStandalone(app, {
  env: {
    DEPLOY_PLATFORM: 'test',
    HONO_HOST: '127.0.0.1',
    KEEP_ALIVE_TIMEOUT: '60000',
    HONO_PORT: String(port),
    NODE_ENV: 'production',
  },
  internalRpc: { app: internalApp, port: 0 },
  lifecycle: { drainDelayMs, managementHost: '127.0.0.1', managementPort: 0, timeoutMs },
});
lifecycle!.markStarted();
const address = server.address();
const internalAddress = internalServer!.address();
process.send?.({
  applicationPort: typeof address === 'object' && address ? address.port : 0,
  internalPort: typeof internalAddress === 'object' && internalAddress ? internalAddress.port : 0,
  managementPort: lifecycle!.managementPort,
});
