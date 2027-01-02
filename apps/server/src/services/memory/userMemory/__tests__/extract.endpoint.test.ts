// @vitest-environment node
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { AgentRuntimeErrorType, ChatErrorType } from '@lobechat/types';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { resolveRuntimeAgentConfig } from '../extract/runtime';

/** Memory extraction builds its runtime itself, so the guard is checked here too. */
let hits: string[] = [];
let server: http.Server;
let baseURL: string;

beforeAll(async () => {
  server = http.createServer((request, response) => {
    hits.push(`${request.method} ${request.url}`);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [{ embedding: [1], index: 0 }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

afterEach(() => {
  hits = [];
  vi.unstubAllEnvs();
});

const embed = (address: string) =>
  resolveRuntimeAgentConfig(
    { model: 'embed-1', provider: 'openai' },
    { openai: { apiKey: 'user-key', baseURL: address } },
  ).embeddings({ dimensions: 1, input: 'hello', model: 'embed-1' });

describe('the endpoint of a user in memory extraction', () => {
  it.each(['', ' ', '\u00A0', '\t'])('is guarded after %j', async (space) => {
    vi.stubEnv('SSRF_ALLOW_PRIVATE_IP_ADDRESS', '0');

    await expect(embed(`${space}${baseURL}`)).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.ProviderBaseURLBlocked,
    });
    expect(hits).toEqual([]);
  });

  it('is called without the white space around it', async () => {
    await embed(`\u00A0${baseURL}\n`);

    expect(hits).toEqual(['POST /v1/embeddings']);
  });

  it('is refused when it names no host', () => {
    expect(() => embed('\u00A0')).toThrow(
      expect.objectContaining({ errorType: ChatErrorType.BadRequest }),
    );
  });
});
