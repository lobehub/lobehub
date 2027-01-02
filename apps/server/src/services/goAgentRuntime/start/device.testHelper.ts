import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { zstdDecompress } from 'node:zlib';

import {
  CLIENT_LLM_WAIT_CAPABILITY,
  GO_LLM_RELAY_CAPABILITY,
  LLM_RELAY_CAPABILITY,
  type LlmCancelData,
  type LlmExecuteData,
} from '@lobechat/agent-gateway-client';
import { ModelRuntime } from '@lobechat/model-runtime';
import { Hono } from 'hono';

import { llmRelayChunks, llmRelayPayload } from '@/server/router-hono/agent/handlers/llmRelay';
import { createStandaloneServer } from '@/server/router-hono/standaloneServer';
import { LlmRelayExecutor } from '@/services/llmRelay/executor';

import { bodyOf, listen } from './vendor.testHelper';

export const local = { model: 'llama3', provider: 'local' };

/** One model call that the gateway was asked to pass on. */
export interface AskedCall {
  channel: string;
  data: LlmExecuteData;
  /** What the device was given to send to the model. */
  payload?: string;
}

/**
 * The Agent Gateway and one page of the user behind it. The page runs the code of the product
 * against the endpoints of the product, and calls a model that only it reaches.
 */
export async function openDevice(modelUrl: () => string, port: number) {
  const asked: AskedCall[] = [];
  const cancelled: LlmCancelData[] = [];
  const pages = new Map<string, LlmRelayExecutor>();
  const gone = new Set<string>();
  const passes = { up: true };
  /** What the page still has to send. It goes out when it is let go. */
  let held: Promise<unknown> | undefined;

  const app = new Hono()
    .get('/api/agent/llm-relay/:callId/payload', async (c) => {
      const response = await llmRelayPayload(c);
      const call = asked.find(({ data }) => data.callId === c.req.param('callId'));
      if (call && response.ok) call.payload = await response.clone().text();
      return response;
    })
    .post('/api/agent/llm-relay/:callId/chunks', llmRelayChunks);
  const lobehub = createStandaloneServer(app, {
    host: '127.0.0.1',
    keepAliveTimeoutMs: 65_000,
    port: 0,
  });
  await lobehub.listen();
  const serverBaseUrl = () => `http://127.0.0.1:${(lobehub.server.address() as AddressInfo).port}`;

  const openPage = (clientId: string) =>
    new LlmRelayExecutor({
      clientId: () => clientId,
      createRuntime: async ({ provider, runtimeProvider }) =>
        ModelRuntime.initializeWithProvider(runtimeProvider, {
          apiKey: 'known-to-the-device',
          baseURL: `${modelUrl()}/v1`,
          dangerouslyAllowBrowser: true,
          providerId: provider,
        } as never) as never,
      fetch: async (url, init) => {
        // Whoever is gone neither finishes a request nor says so.
        if (gone.has(clientId)) return new Promise<Response>(() => {});
        await held;
        return fetch(url, init);
      },
      serverBaseUrl: serverBaseUrl(),
    });

  const gateway = await listen(async (request, response) => {
    if (!passes.up) return void response.writeHead(503).end();
    const { data, operationId } = JSON.parse((await bodyOf(request)).toString() || '{}');
    let delivered: number | undefined;
    if (request.url!.endsWith('/llm-execute')) {
      asked.push({ channel: operationId, data });
      const reached = pages.get(data.preferredClientId) ?? [...pages.values()][0];
      delivered = reached ? 1 : 0;
      void reached?.execute(data, { channelOperationId: operationId });
    } else if (request.url!.endsWith('/llm-cancel')) {
      cancelled.push(data);
      for (const page of pages.values()) page.cancel(data);
    }
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ delivered, engine: 'go-v1', success: true }));
  }, port);

  const page = {
    /** The page is gone, with what it was doing. Nobody hears of it. */
    close: (clientId = 'tab') => {
      pages.delete(clientId);
      gone.add(clientId);
    },
    /** What it says about itself when it sends a message. */
    executor: (clientId = 'tab') => ({
      capabilities: [LLM_RELAY_CAPABILITY, CLIENT_LLM_WAIT_CAPABILITY, GO_LLM_RELAY_CAPABILITY],
      clientId,
      providers: ['openai', local.provider],
    }),
    /** Keeps everything back that a page sends to LobeHub, until the promise is there. */
    hold: (until?: Promise<unknown>) => void (held = until),
    open: (clientId = 'tab') => {
      gone.delete(clientId);
      pages.set(clientId, openPage(clientId));
    },
  };
  return {
    asked,
    cancelled,
    close: () => {
      gateway.close();
      lobehub.server.closeAllConnections();
      lobehub.server.close();
    },
    /** Whether the gateway passes anything on. */
    gateway: passes,
    page,
    reset: () => {
      asked.length = 0;
      cancelled.length = 0;
      page.hold();
      passes.up = true;
      pages.clear();
      page.open();
    },
  };
}

const decompress = promisify(zstdDecompress);

/** Every bucket of an object store, as far as the traces of both engines need one. */
export async function openStore(port: number) {
  const objects = new Map<string, Buffer>();
  /** What a writer noted about an object. Readers get it back. */
  const notes = new Map<string, Record<string, string>>();
  const etagOf = (body: Buffer) => `"${createHash('md5').update(body).digest('hex')}"`;
  const server = await listen(async (request, response) => {
    const { pathname: key, searchParams } = new URL(request.url!, 'http://store');
    const body = await bodyOf(request);
    const stored = objects.get(key);
    const fail = (status: number, code: string) =>
      response
        .writeHead(status, { 'content-type': 'application/xml' })
        .end(`<Error><Code>${code}</Code><Message>${code}</Message></Error>`);
    switch (request.method) {
      case 'PUT': {
        const { 'if-match': match, 'if-none-match': none } = request.headers;
        if ((none && stored) || (match && (!stored || etagOf(stored) !== match)))
          return fail(412, 'PreconditionFailed');
        const sum = request.headers['x-amz-checksum-sha256'];
        objects.set(key, body);
        notes.set(
          key,
          Object.fromEntries(
            Object.entries(request.headers).filter(([name]) => name.startsWith('x-amz-meta-')),
          ) as Record<string, string>,
        );
        return response
          .writeHead(200, { etag: etagOf(body), ...(sum && { 'x-amz-checksum-sha256': sum }) })
          .end();
      }
      case 'DELETE': {
        objects.delete(key);
        return response.writeHead(204).end();
      }
      case 'POST': {
        if (!searchParams.has('delete')) return fail(501, 'NotImplemented');
        for (const [, name] of body.toString().matchAll(/<Key>([^<]+)<\/Key>/g))
          objects.delete(`${key.replace(/\/$/, '')}/${name}`);
        return response.writeHead(200).end('<DeleteResult></DeleteResult>');
      }
      default: {
        if (searchParams.has('list-type')) {
          const [bucket, prefix] = [key.replace(/\/$/, ''), searchParams.get('prefix') ?? ''];
          const names = [...objects.keys()]
            .filter((name) => name.startsWith(`${bucket}/${prefix}`))
            .map((name) => `<Contents><Key>${name.slice(bucket.length + 1)}</Key></Contents>`);
          return response
            .writeHead(200)
            .end(
              `<ListBucketResult><IsTruncated>false</IsTruncated>${names.join('')}</ListBucketResult>`,
            );
        }
        if (!stored) return fail(404, 'NoSuchKey');
        response.writeHead(200, {
          ...notes.get(key),
          'content-length': stored.length,
          'etag': etagOf(stored),
        });
        return response.end(request.method === 'HEAD' ? undefined : stored);
      }
    }
  }, port);
  return {
    ...server,
    objects,
    /** The finished trace of a run. */
    trace: async (operationId: string) => {
      const found = [...objects].find(
        ([key]) => key.endsWith(`/${operationId}.json.zst`) && !key.includes('/_partial/'),
      );
      return found && JSON.parse((await decompress(found[1])).toString());
    },
  };
}
