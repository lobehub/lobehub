// @vitest-environment node
import { once } from 'node:events';
import { createServer } from 'node:http';

import { ModelRuntime } from '@lobechat/model-runtime';
import { describe, expect, it } from 'vitest';

import { type AttemptBoundary, classifyFailure, evidenceFor } from './modelEvidence';

describe('durable model dispatch', () => {
  it.each([
    ['openai', 'gpt-4o', 400],
    ['openai', 'gpt-5', 400],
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
          JSON.stringify({
            error:
              status === 400
                ? {
                    message:
                      'Maximum context length is 8000 tokens. Your messages resulted in 8732 tokens.',
                    code: 'context_length_exceeded',
                    type: 'invalid_request_error',
                  }
                : { message: 'limited', code: 429, type: 'rate_limit_error' },
          }),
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
        const boundary: AttemptBoundary = {
          called: true,
          output: false,
          digest: 'fixture',
          diagnostics: {},
          trace: false,
        };
        const failure = await runtime.chat!(
          {
            model,
            stream: true,
            messages: [{ role: 'user', content: 'local fixture' }],
          },
          { diagnostics: boundary.diagnostics },
        ).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(failure).toBeDefined();
        expect(requests).toBe(1);
        const result = classifyFailure(boundary, failure);
        if (provider !== 'google') {
          expect(result.disposition).toBe(status ? 'rejected' : 'unknown');
          expect(JSON.parse(evidenceFor(boundary, result).mappingJson).status).toBe(
            status || undefined,
          );
          if (status === 400) {
            expect(result.errorClass).toBe('context_length_exceeded');
            expect(result.overflow).toEqual({ input: 8732, limit: 8000, scope: 'context' });
          }
          if (status === 429) expect(result.errorClass).toBe('rate_limited');
          expect(classifyFailure({ ...boundary, output: true }, failure).disposition).toBe(
            'unknown',
          );
        }
      } finally {
        local.closeAllConnections();
        local.close();
      }
    },
  );
});
