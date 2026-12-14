// Process fixture for lifecycle.process.test.ts; never imported by the application.
import { Hono } from 'hono';
import { streamText } from 'hono/streaming';

import { afterResponse, requestScope } from '../../../utils/requestScope';
import { startStandalone } from '../../startStandalone';

const [drainDelayMs, timeoutMs] = process.argv.slice(2).map(Number);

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
  .all('*', (c) => c.text('ok'));

const { lifecycle, server } = await startStandalone(app, {
  env: {
    DEPLOY_PLATFORM: 'test',
    HONO_HOST: '127.0.0.1',
    HONO_KEEP_ALIVE_TIMEOUT_MS: '60000',
    HONO_PORT: '0',
    NODE_ENV: 'production',
  },
  lifecycle: { drainDelayMs, managementHost: '127.0.0.1', managementPort: 0, timeoutMs },
});
lifecycle!.markStarted();
const address = server.address();
process.send?.({
  applicationPort: typeof address === 'object' && address ? address.port : 0,
  managementPort: lifecycle!.managementPort,
});
