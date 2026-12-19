// @vitest-environment node
import { once } from 'node:events';
import { createServer } from 'node:http';

import { ModelRuntime } from '@lobechat/model-runtime';
import { describe, expect, it } from 'vitest';

describe('durable model dispatch', () => {
  it.each([
    ['openai', 'gpt-4o', 429],
    ['openai', 'gpt-4o', 0],
    ['anthropic', 'claude-sonnet-4', 429],
    ['anthropic', 'claude-sonnet-4', 0],
    ['google', 'gemini-2.5-flash', 429],
  ] as const)(
    'sends one HTTP request to %s for %s after upstream status %s',
    async (provider, model, status) => {
      let requests = 0;
      const local = createServer((req, res) => {
        requests++;
        req.resume();
        if (!status) {
          req.socket.destroy();
          return;
        }
        res.writeHead(status, { 'content-type': 'application/json', 'retry-after-ms': '1' });
        res.end(
          JSON.stringify({ error: { message: 'limited', code: 429, type: 'rate_limit_error' } }),
        );
      });
      local.listen(0, '127.0.0.1');
      await once(local, 'listening');
      try {
        const address = local.address();
        if (!address || typeof address === 'string') throw new Error('Expected a local socket.');
        const baseURL = 'http://127.0.0.1:' + address.port;
        const runtime = ModelRuntime.createProviderRuntime(provider, {
          apiKey: 'local-fixture',
          baseURL,
          maxRetries: 0,
        });
        await expect(
          runtime.chat!({
            model,
            stream: true,
            messages: [{ role: 'user', content: 'local fixture' }],
          }),
        ).rejects.toBeDefined();
        expect(requests).toBe(1);
      } finally {
        local.closeAllConnections();
        local.close();
      }
    },
  );
});
