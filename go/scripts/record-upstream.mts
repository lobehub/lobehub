/**
 * Records what surrounds a model request in the TypeScript server: how the
 * vendors' libraries repeat it, when the router tries the next channel, sealed
 * key vaults, and which addresses of users are called.
 *
 *   tsx scripts/record-upstream.mts > upstream.jsonl
 */
import { once } from 'node:events';
import * as http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '../..');
const load = (file: string) => import(pathToFileURL(path.resolve(root, file)).href);
const need = createRequire(path.resolve(root, 'packages/model-runtime/package.json'));
const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
console.log = console.warn = console.error = console.info = console.debug = () => {};

const NOW = 1_766_491_724_000;
Date.now = () => NOW;
Math.random = () => 0.5;

interface Reply {
  headers?: Record<string, string>;
  /** 0 breaks the connection. */
  status: number;
}
let replies: Reply[] = [];
let seen: (string | undefined)[][] = [];
let waits: number[] = [];
const server = http.createServer((request, response) => {
  request.resume();
  request.on('end', () => {
    seen.push([request.headers['x-stainless-retry-count'], request.headers['amz-sdk-request']] as string[]);
    const reply = replies.length > 1 ? replies.shift()! : replies[0];
    if (!reply.status) return void request.socket.destroy();
    response.writeHead(reply.status, { date: new Date(NOW).toUTCString(), 'content-type': 'application/json', ...reply.headers });
    response.end('{"error":{"message":"no"}}');
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as any).port}`;

// A wait between two attempts is a timer set after an answer. The limits of
// the libraries are longer than any wait used here.
const setTimer = globalThis.setTimeout;
globalThis.setTimeout = ((run: () => void, wait = 0, ...rest: any[]) => {
  const stack = new Error('from').stack!;
  if (!/retryRequest|sleep|delay|refreshRetryToken/i.test(stack)) return setTimer(run, wait, ...rest);
  waits.push(Math.max(0, wait || 0));
  return setTimer(run, 0);
}) as typeof setTimeout;

const { default: OpenAI } = need('openai');
const { default: Anthropic } = need('@anthropic-ai/sdk');
const { GoogleGenAI } = need('@google/genai');
const { default: createClient } = need('@azure-rest/ai-inference');
const { AzureKeyCredential } = need('@azure/core-auth');
const { BedrockRuntimeClient, InvokeModelCommand } = need('@aws-sdk/client-bedrock-runtime');
const { NodeHttpHandler } = createRequire(need.resolve('@aws-sdk/client-bedrock-runtime'))('@smithy/node-http-handler');

const messages = [{ content: 'hi', role: 'user' }];
const clients: Record<string, (most?: number) => Promise<unknown>> = {
  anthropic: (maxRetries) => new Anthropic({ apiKey: 'fake', baseURL: base, ...(maxRetries !== undefined && { maxRetries }) })
    .messages.create({ max_tokens: 1, messages, model: 'm' }),
  aws: (most) => new BedrockRuntimeClient({
    credentials: { accessKeyId: 'fake', secretAccessKey: 'fake' }, endpoint: base, region: 'us-east-1',
    requestHandler: new NodeHttpHandler(), ...(most === 0 && { maxAttempts: 1 }),
  }).send(new InvokeModelCommand({ body: '{}', modelId: 'm' })),
  azure: (most) => createClient(base, new AzureKeyCredential('fake'), { allowInsecureConnection: true, ...(most === 0 && { retryOptions: { maxRetries: 0 } }) })
    .path('/chat/completions').post({ body: { messages } }),
  google: (most) => new GoogleGenAI({ apiKey: 'fake', httpOptions: { baseUrl: base, ...(most === 0 && { retryOptions: { attempts: 1 } }) } })
    .models.generateContent({ contents: 'hi', model: 'm' }),
  openai: (maxRetries) => new OpenAI({ apiKey: 'fake', baseURL: base, ...(maxRetries !== undefined && { maxRetries }) })
    .chat.completions.create({ messages, model: 'm' }),
};
const on = (status: number, headers?: Record<string, string>): Reply => ({ headers, status });
const later = (seconds: number) => new Date(NOW + seconds * 1000).toUTCString();
const scripts: Reply[][] = [
  ...[0, 200, 400, 401, 403, 404, 408, 409, 413, 422, 424, 425, 429, 500, 501, 502, 503, 504, 505, 529].map((status) => [on(status)]),
  [on(500), on(200)],
  [on(429), on(0), on(401)],
  ...[
    { 'x-should-retry': 'true' }, { 'x-should-retry': 'false' }, { 'retry-after': '3' }, { 'retry-after': '1.5' }, { 'retry-after': '0' },
    { 'retry-after': '-4' }, { 'retry-after': '90' }, { 'retry-after': 'soon' }, { 'retry-after': '7 s' }, { 'retry-after': later(20) }, { 'retry-after': later(-20) },
    { 'retry-after-ms': '1234' }, { 'retry-after-ms': '0', 'retry-after': '2' }, { 'retry-after-ms': 'x', 'retry-after': '2' },
    { 'retry-after-ms': '70000' }, { 'x-ms-retry-after-ms': '321' }, { 'x-amz-retry-after': '2222' }, { 'x-amz-retry-after': '9999' },
    { 'x-amzn-errortype': 'ThrottlingException:http://x' },
  ].flatMap((headers) => [429, 503, 500, 400].map((status) => [on(status, headers as any)])),
];
for (const [client, call] of Object.entries(clients)) {
  for (const script of scripts) {
    for (const most of script.length === 1 && script[0].headers === undefined ? [undefined, 0, 1, 4] : [undefined]) {
      replies = [...script];
      seen = [];
      waits = [];
      await (async () => call(most))().catch(() => {});
      print({ client, headers: seen, kind: 'retry', most, script, waits });
    }
  }
}
server.closeAllConnections();
server.close();

const { shouldStopFallbackForError } = await load('packages/model-runtime/src/utils/routeFallback.ts');
const { ERROR_CODE_SPECS } = await load('packages/model-runtime/src/errors/specs.ts');
const texts = [
  'no', 'Your API key is wrong', 'BILLING hard limit', 'at capacity', '403 Forbidden', 'rate limit reached', 'Request timed out.', 'connection timeout',
  'the engine is overloaded', 'Permission Denied', 'quota used up', 'model not found', 'temporarily unavailable', 'too many requests', 'unauthorized',
  'unable to process input image', 'Failed to decode image data', 'prompt is too long: 9 tokens', 'maximum context length is 8', 'invalid schema for response_format',
  'Invalid input', 'invalid request', 'messages with role tool', 'missing required parameter: x', 'tool_choice', 'unsupported parameter', 'request too large for model',
  'does not support parameter', 'assistant message prefill', 'conversation must end with a user message', 'expected a string', 'input is too long',
  'input tokens exceed 5', 'invalid type for x', 'maximum allowed number of input tokens', 'maximum input length', 'request body too large', 'schema validation error',
  'too many input tokens', 'unrecognized request argument', 'prompt is too long, quota used up',
];
const codes = [
  'accountdeactivated', 'DeploymentNotFound', 'invalid_api_key', 'InvalidAPIKey', 'insufficient_quota', 'model_not_found', 'quota_exceeded', 'rate_limit_exceeded',
  'InsufficientQuota', 'context_length_exceeded', 'invalid_request_error', 'invalid_schema', 'invalid_type', 'invalid_value', 'json_schema_validation_error',
  'string_above_max_length', 'content_filter', 'Content_Policy_Violation', 'rate_limit_exceeded_x',
];
const biz = (error: unknown) => ({ error, errorType: 'ProviderBizError', provider: 'openai' });
const failures: unknown[] = [
  ...Object.keys(ERROR_CODE_SPECS).flatMap((errorType) => [{ errorType }, { error: { message: 'quota', status: 429 }, errorType }]),
  ...texts.flatMap((message) => [biz({ message }), biz({ message, status: 400 }), biz({ message, status: 429 })]),
  ...codes.flatMap((code) => [biz({ code }), biz({ error: { type: code } }), biz({ code, message: 'invalid request' }), biz({ code, statusCode: 401 }), biz([code])]),
  ...[400, 401, 402, 403, 404, 408, 409, 413, 422, 423, 425, 429, 500, 503, '429'].flatMap((status) => [
    biz({ message: 'invalid request', status }), biz({ error: { httpStatusCode: status, message: 'invalid request' } }), biz({ message: 'invalid request', statuscode: status, code: status }),
  ]),
  biz({ choices: [{ finish_reason: 'content_filter' }], status: 429 }),
  biz({ a: { b: { c: 'quota', d: 'invalid request' } } }), biz({ a: { b: { c: { d: 'quota' } } } }), biz({ a: { b: { c: 'invalid request' } } }), biz({ a: { b: { c: { d: 'invalid request' } } } }),
  biz({ headers: { x: 'quota' }, message: 'invalid request' }), biz({ message: 'invalid request', stack: 'quota' }), biz({ message: 'invalid request', quota: 1 }),
  biz({ message: 'invalid', other: 'request' }), biz(null), biz('invalid request'),
];
for (const failure of failures) print({ failure, kind: 'fallback', stop: shouldStopFallbackForError(failure) });

const { KeyVaultsGateKeeper } = await load('apps/server/src/modules/KeyVaultsEncrypt/index.ts');
for (const bytes of [16, 24, 32]) {
  const secret = Buffer.alloc(bytes, bytes).toString('base64');
  process.env.KEY_VAULTS_SECRET = secret;
  const vault = await KeyVaultsGateKeeper.initWithEnvKey();
  const fields = JSON.stringify({ apiKey: 'fake-密钥-🔑', baseURL: 'http://x/"' });
  print({ fields, kind: 'vault', sealed: await vault.encrypt(fields), secret });
}

// \uFEFF and \u3000 are white space for String.prototype.trim.
const { AiProviderBaseURLSchema } = await load('packages/model-bank/src/types/aiProvider.ts');
const { LobeOpenAI } = await load('packages/model-runtime/src/providers/openai/index.ts');
const typed = 'https://typed.test/v1';
const addresses = [
  typed, ` ${typed}`, `${typed}  `, ` ${typed} `, `\n${typed}`, `${typed}\n`, `\t${typed}`, `${typed}\t`, `\r\n ${typed}\t\r\n`, `\u3000${typed}\uFEFF`,
  ' ', '\n', 'typed.test', ' typed.test ', 'https:/typed.test', ' https:/typed.test ', 'https:typed.test', 'ftp://typed.test', 'https://typed .test',
];
for (const address of addresses) {
  const valid = AiProviderBaseURLSchema.safeParse(address).success;
  print({ address, called: valid ? new LobeOpenAI({ apiKey: 'fake', baseURL: address }).baseURL : null, kind: 'address' });
}
process.exit(0);
