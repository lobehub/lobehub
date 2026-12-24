// Replaces the AWS and Azure AI SDKs in the recorders: the real clients, with
// a transport that answers from this process.
import { once } from 'node:events';
import * as http from 'node:http';
import * as http2 from 'node:http2';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';

const state = globalThis as any;
const load = createRequire(path.resolve(state.recordRoot, 'packages/model-runtime/package.json'));
const aws = load('@aws-sdk/client-bedrock-runtime');
const azure = load('@azure-rest/ai-inference');

const listen = async (server: any) => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  server.unref();
  return (server.address() as AddressInfo).port;
};
/** Port 1 refuses connections, like an upstream that is down. */
const portOf = async (server: () => Promise<number>) =>
  state.recordReply().end === 'refused' ? 1 : server();
/** Hides the port that was refused. */
const refused = (error: any) => {
  error.message = error.message.replace('127.0.0.1:1', '127.0.0.1:443');
  throw error;
};
const bodyOf = (reply: any) => Buffer.from(reply.body, reply.encoding ?? 'utf8');
/** The body in the reads the reply asks for. */
const readsOf = (reply: any) => {
  const bytes = bodyOf(reply);
  const cuts = [0, ...(reply.cuts ?? []), bytes.length];
  return cuts.slice(1).map((end, i) => bytes.subarray(cuts[i], end)).filter((b) => b.length);
};
const write = async (out: any, reads: Uint8Array[]) => {
  for (const read of reads) {
    await new Promise((resolve) => out.write(read, resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }
};

let http2Port: Promise<number> | undefined;
const http2Server = () =>
  (http2Port ??= listen(
    http2.createServer().on('stream', async (stream) => {
      stream.on('error', () => {});
      const reply = state.recordReply();
      stream.respond({
        ':status': reply.status ?? 200, 'content-type': 'application/vnd.amazon.eventstream',
        ...reply.headers,
      });
      // A reset must not overtake the headers.
      if (!reply.body) await new Promise((resolve) => setTimeout(resolve, 20));
      await write(stream, readsOf(reply));
      if (!reply.end) stream.end();
      else if (reply.end === 'reset') stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
      else stream.session?.destroy();
    }),
  ));
const { NodeHttp2Handler } = createRequire(load.resolve('@aws-sdk/client-bedrock-runtime'))(
  '@smithy/node-http-handler',
);
export const { InvokeModelCommand, InvokeModelWithResponseStreamCommand } = aws;
export class BedrockRuntimeClient extends aws.BedrockRuntimeClient {
  constructor(config: any) {
    const handler = new NodeHttp2Handler();
    const handle = async (request: any, options: any) => {
      if (state.recordRequest) return state.recordRequest(request);
      const port = await portOf(http2Server);
      const local = Object.assign(request.clone(), { hostname: '127.0.0.1', port, protocol: 'http:' });
      return handler.handle(local, options).catch(refused);
    };
    super({ ...config, ...(!state.recordRequest && { maxAttempts: 1 }), requestHandler: { handle } });
  }
}

let httpPort: Promise<number> | undefined;
const httpServer = () =>
  (httpPort ??= listen(
    http.createServer(async (request, response) => {
      request.resume();
      const reply = state.recordReply();
      response.writeHead(reply.status ?? 200, reply.statusText, reply.headers);
      response.flushHeaders();
      await write(response, readsOf(reply));
      if (!reply.end) response.end();
      else if (reply.end === 'reset') response.socket?.resetAndDestroy();
      else response.socket?.destroy();
    }),
  ));
const { createDefaultHttpClient } = createRequire(load.resolve('@azure-rest/ai-inference'))(
  '@azure/core-rest-pipeline',
);
const httpClient = createDefaultHttpClient();
const createClient = (url: string, credential: unknown, options: any) =>
  azure.default(url, credential, {
    ...options,
    ...(!state.recordRequest && { retryOptions: { maxRetries: 0 } }),
    httpClient: {
      sendRequest: async (request: any) => {
        if (state.recordRequest) return state.recordRequest(request);
        const { pathname, search } = new URL(request.url);
        request.allowInsecureConnection = true;
        request.url = `http://127.0.0.1:${await portOf(httpServer)}${pathname}${search}`;
        return httpClient.sendRequest(request).catch(refused);
      },
    },
  });
export default createClient;
