/**
 * Records the HTTP request LobeHub's TypeScript runtime sends for each call, as
 * the reference for loop/provider. Nothing leaves this process.
 *
 *   tsx loop/scripts/record-requests.mts <calls.jsonl> <blob directory> > requests.jsonl
 */
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '../../..');
const [input, blobs] = process.argv.slice(2);
if (!blobs) throw new Error('usage: record-requests.mts <calls.jsonl> <blobs>');
const load = (file: string) => import(pathToFileURL(path.resolve(root, file)).href);

interface Media {
  blob: string;
  mimeType: string;
}
interface Head {
  bytes?: number;
  mimeType: string;
}
/** `error` is what a download says that got no answer, `large` a file over the limit. */
let assets: Record<string, { error?: string; head?: Head | null; large?: boolean; sent?: Media; source?: Media; status?: number }> = {};
const read = (media: Media) => readFileSync(path.join(blobs, media.blob));

const state = globalThis as any;
state.recordRoot = path.resolve(root);
state.recordDownload = async (url: string, init?: { method?: string }) => {
  if (init?.method === 'HEAD') {
    const head = assets[url]?.head;
    if (!head) return new Response(null, { status: 403 });
    const headers = new Headers({ 'content-type': head.mimeType });
    if (head.bytes !== undefined) headers.set('content-length', String(head.bytes));
    return new Response(null, { headers });
  }
  const { error, large, source, status = 200 } = assets[url] ?? {};
  if (error) throw new Error(error);
  if (large) return new Response('x', { headers: { 'content-length': String(2 ** 40) } });
  if (!source) throw new Error(`no asset for ${url}`);
  return new Response(read(source), { headers: { 'content-type': source.mimeType }, status });
};
const STUBS: Record<string, string> = {
  '@lobechat/business-model-runtime': 'offline-router.cts',
  '@lobechat/ssrf-safe-fetch': 'offline-fetch.cts',
  '@aws-sdk/client-bedrock-runtime': 'offline-sdks.cts',
  '@azure-rest/ai-inference': 'offline-sdks.cts',
  'google-auth-library': 'offline-google-auth.cts',
};
registerHooks({
  resolve: (specifier, context, next) =>
    // offline-sdks.cts itself loads the real packages.
    specifier in STUBS && !context.parentURL?.endsWith('package.json')
      ? { shortCircuit: true, url: new URL(STUBS[specifier], import.meta.url).href }
      : next(specifier, context),
});

let captured: any;
// What the upstream says to the first request of the call, and whether another came.
let refusal: string | undefined;
let resent = false;
let modelsDev: any;
globalThis.fetch = (async (target: any, init: any) => {
  if (String(target).startsWith('https://models.dev/')) {
    if (!modelsDev) throw new TypeError('fetch failed');
    return Response.json({ 'opencode-go': { models: modelsDev } });
  }
  const request = target instanceof Request ? target : undefined;
  const headers: Record<string, string> = {};
  new Headers(init?.headers ?? request?.headers).forEach((value, name) => {
    if (name.startsWith('x-stainless-') || name === 'x-goog-api-client') return;
    // The SDK's own user-agent, not one LobeHub sets.
    if (name === 'user-agent' && /^(\w+\/JS \d|google-genai-sdk\/|ollama-js\/|@huggingface\/)/.test(value)) return;
    headers[name] = value;
  });
  const body = init?.body ?? (request ? await request.text() : undefined);
  if (refusal && captured && !resent) {
    resent = true;
    captured = undefined;
  }
  captured ??= {
    body: typeof body === 'string' ? body : Buffer.from(body ?? '').toString('utf8'),
    headers,
    method: init?.method ?? request?.method ?? 'GET',
    // As fetch sends it, for example without a port the scheme implies.
    url: new Request(String(request?.url ?? target)).url,
  };
  return new Response(JSON.stringify({ error: { message: refusal ?? 'recorded', type: 'invalid_request_error' } }), {
    headers: { 'content-type': 'application/json' },
    status: 400,
  });
}) as typeof fetch;

/** What the AWS and Azure AI SDKs send. Names an SDK gives itself are left out. */
state.recordRequest = (request: any) => {
  const headers: Record<string, string> = {};
  const all = typeof request.headers.toJSON === 'function' ? request.headers.toJSON() : request.headers;
  for (const [name, value] of Object.entries(all))
    if (!/^(accept-encoding|amz-sdk-.*|content-length|host|user-agent|x-amz-user-agent|x-ms-.*)$/i.test(name) || state.recordAllHeaders)
      headers[name.toLowerCase()] = String(value);
  captured ??= {
    body: Buffer.from(request.body ?? '').toString('utf8'),
    headers,
    method: request.method,
    url: request.url ?? `${request.protocol}//${request.hostname}${request.path}`,
  };
  throw Object.assign(new Error('recorded'), { $metadata: {} });
};

// The runtime logs the failures this script causes.
console.log = console.warn = console.error = console.info = console.debug = () => {};

const lines = readFileSync(input, 'utf8').split('\n').filter(Boolean);
const ENV = new Set<string>();
const useEnv = (env: Record<string, string | null> = {}) => {
  for (const name of ENV) delete process.env[name];
  for (const [name, value] of Object.entries(env)) {
    ENV.add(name);
    if (typeof value === 'string') process.env[name] = value;
    else delete process.env[name];
  }
};
// Some modules read a variable once, so a file of calls has one value for it.
useEnv(JSON.parse(lines[0]).env);

const { LobeHubAI } = await load('packages/model-runtime/src/providers/lobehub/index.ts');
const { baseRuntimeMap } = await load(
  'packages/model-runtime/src/core/RouterRuntime/baseRuntimeMap.ts',
);
const { ModelRuntime } = await load('packages/model-runtime/src/core/ModelRuntime.ts');
const { setInlineImageNormalizer } = await load(
  'packages/model-runtime/src/core/contextBuilders/inlineImageBudget.ts',
);
const { LobeVertexAI } = await load('packages/model-runtime/src/providers/vertexai/index.ts');
const { createHash } = await import('node:crypto');
setInlineImageNormalizer(async (image: { base64: string; mimeType: string }) => {
  const raw = Buffer.from(image.base64, 'base64');
  const digest = createHash('sha256').update(raw).digest('hex');
  const asset =
    assets[`sha256:${digest}`] ??
    Object.values(assets).find(({ source }) => source && read(source).equals(raw));
  if (!asset?.sent) return image;
  return { base64: read(asset.sent).toString('base64'), mimeType: asset.sent.mimeType };
});

const { providerRuntimeMap } = await load('packages/model-runtime/src/runtimeMap.ts');
const vendorRuntimeMap: any = { ...providerRuntimeMap, ...baseRuntimeMap };
// The runtime reads models.dev once per process, so a file of calls has one answer.
modelsDev = JSON.parse(lines[0]).modelsDev;

const credentials = (apiType: string, foreign?: boolean, none?: boolean) =>
  none ? {} :
  apiType === 'githubcopilot'
    ? { bearerToken: 'offline', bearerTokenExpiresAt: Number.MAX_SAFE_INTEGER, oauthAccessToken: 'account' }
    : { apiKey: apiType === 'huggingface' && !foreign ? 'hf_offline' : 'offline' };

for (const line of lines) {
  const call = JSON.parse(line);
  if (call.options?.sessionId) crypto.randomUUID = () => call.options.sessionId;
  assets = call.assets ?? {};
  useEnv(call.env);
  captured = undefined;
  refusal = call.refusal;
  resent = false;
  let error: any;
  try {
    const { apiType, channelId, foreignKey, noKey, options: channel, provider, routerId } = call.route;
    let runtime: any;
    if (provider === 'lobehub') {
      // The real router, with this channel as its only one.
      state.recordRouters = [
        {
          apiType,
          id: routerId,
          options: [{ ...channel, apiKey: 'offline', apiType, ...(channelId && { id: channelId }) }],
        },
      ];
      runtime = new LobeHubAI({ apiKey: 'offline' });
    } else {
      runtime =
        apiType === 'vertexai'
          ? LobeVertexAI.initFromVertexAI({ ...channel, id: provider })
          : new vendorRuntimeMap[apiType]({
              ...channel, ...credentials(apiType, foreignKey, noKey),
              // A user's own provider has no id, and a gateway would take it for a channel's.
              ...(apiType in baseRuntimeMap && { id: provider }),
            });
    }
    const activation = call.options?.toolActivationContext;
    const answer: Response = await new ModelRuntime(runtime).chat(call.payload, {
      ...call.options,
      ...(activation && { getToolActivationContext: async () => activation }),
    });
    // Hugging Face's client only reports what it refuses once it is read.
    if (!captured) error = { errorType: /"type":"(\w+)"\}\s*$/.exec(await answer.text())?.[1] };
  } catch (cause) {
    error = cause;
  }
  process.stdout.write(
    JSON.stringify({
      name: call.name,
      ...(captured
        ? { request: captured, ...(resent && { resent }) }
        : { refused: error?.errorType ?? String(error instanceof Error ? error.name : '') }),
    }) + '\n',
  );
}
