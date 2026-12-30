/**
 * Records how LobeHub's TypeScript runtime reads an upstream response: the
 * events it streams, what the server engine keeps of them and the error it
 * throws. Nothing leaves this process.
 *
 *   tsx scripts/record-replies.mts <replies.jsonl> > events.jsonl
 */
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const [input] = process.argv.slice(2);
if (!input) throw new Error('usage: record-replies.mts <replies.jsonl>');
// Loaded as CommonJS: some packages only resolve their exports that way.
const require = createRequire(import.meta.url);
const load = (file: string) => require(path.resolve(root, file));

const here = (name: string) => new URL(name, import.meta.url).href;
const STUBS: Record<string, string> = {
  '@/business/server/recordModelCompletionFailure': 'offline-server.cts',
  '@/server/utils/invocationDeadline': 'offline-server.cts',
  '../executorHelpers': 'offline-server.cts',
  '@lobechat/business-model-runtime': 'offline-router.cts',
  '@lobechat/ssrf-safe-fetch': 'offline-fetch.cts',
  '@aws-sdk/client-bedrock-runtime': 'offline-sdks.cts',
  '@azure-rest/ai-inference': 'offline-sdks.cts',
  'google-auth-library': 'offline-google-auth.cts',
};
registerHooks({
  resolve(specifier, context, next) {
    // offline-sdks.cts itself loads the real packages.
    if (specifier in STUBS && !context.parentURL?.endsWith('package.json'))
      return { shortCircuit: true, url: here(STUBS[specifier]) };
    if (specifier.endsWith('/utils/uuid'))
      return { shortCircuit: true, url: here('offline-uuid.cts') };
    return next(specifier, context);
  },
});

const state = globalThis as any;
state.recordRoot = path.resolve(root);
state.recordDownload = async () => new Response('offline', { status: 404 });
const START = 1_766_491_724_000;
let clock = START;
let calls = 0;
Date.now = () => clock;

interface Reply {
  body: string;
  /** Byte offsets where one read ends and the next begins. */
  cuts?: number[];
  /** Base64 body, for binary streams. */
  encoding?: 'base64';
  end?: 'closed' | 'refused' | 'reset';
  headers?: Record<string, string>;
  status?: number;
  statusText?: string;
  /** Milliseconds each read takes. */
  tick?: number;
}
let replies: Reply[] = [];
const respond = (reply: Reply) => {
  if (reply.end === 'refused')
    throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:443') });
  const bytes = Buffer.from(reply.body, reply.encoding ?? 'utf8');
  const cuts = [0, ...(reply.cuts ?? []), bytes.length];
  const call = calls;
  const reads = cuts
    .slice(1)
    .map((end, i) => bytes.subarray(cuts[i], end))
    .filter((b) => b.length);
  const stream = new ReadableStream(
    {
      async pull(controller) {
        // Each read is its own task, as on a socket. LobeHub reads a clone of
        // the body too, and an error in the same task would drop the last read.
        await new Promise((resolve) => setImmediate(resolve));
        // A call that crashed may leave its reads behind.
        if (call === calls) clock += reply.tick ?? 0;
        const next = reads.shift();
        if (next) controller.enqueue(new Uint8Array(next));
        else if (!reply.end) controller.close();
        else {
          const cause =
            reply.end === 'reset'
              ? Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
              : Object.assign(new Error('other side closed'), {
                  code: 'UND_ERR_SOCKET',
                  name: 'SocketError',
                });
          controller.error(new TypeError('terminated', { cause }));
        }
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(stream, {
    headers: { 'x-should-retry': 'false', ...reply.headers },
    status: reply.status ?? 200,
    statusText: reply.statusText,
  });
};
globalThis.fetch = (async (target: any) => {
  if (String(target).startsWith('https://models.dev/')) throw new TypeError('fetch failed');
  // Copilot gets a new token after a 401, and is refused again with the same reply.
  if (String(target).endsWith('/copilot_internal/v2/token'))
    return Response.json({ expires_at: Number.MAX_SAFE_INTEGER, token: 'offline' });
  const next = replies.length > 1 ? replies.shift() : replies[0];
  return respond(next!);
}) as typeof fetch;
state.recordReply = () => replies[0];

const print = process.stdout.write.bind(process.stdout);
console.log = console.warn = console.error = console.info = console.debug = () => {};

const { providerRuntimeMap } = load('packages/model-runtime/src/runtimeMap.ts');
const { baseRuntimeMap } = load('packages/model-runtime/src/core/RouterRuntime/baseRuntimeMap.ts');
const { LobeVertexAI } = load('packages/model-runtime/src/providers/vertexai/index.ts');
const { ModelRuntime } = load('packages/model-runtime/src/core/ModelRuntime.ts');
const { ServerCallLlmAttempt } = load(
  'apps/server/src/modules/AgentRuntime/adapters/serverCallLlmAttempt.ts',
);

const withoutStack = (json: string) => json.replaceAll(/,"stack":"(?:[^"\\]|\\.)*"/g, '');
/** An error as JSON, without its stack. */
const plain = (error: any): any =>
  JSON.parse(
    JSON.stringify(error, (key, value) => (key === 'stack' ? undefined : value)) ?? 'null',
  );
/** The error behind one of the runtime's own, which JSON leaves out. */
const behind = (error: any) =>
  error instanceof Error &&
  error.cause instanceof Error &&
  !Object.prototype.propertyIsEnumerable.call(error, 'cause')
    ? {
        cause: {
          code: (error.cause as any).code,
          message: error.cause.message,
          name: error.cause.name,
        },
      }
    : {};
const describe = (error: any) => ({
  ...behind(error),
  ...(error instanceof Error && { message: withoutStack(error.message), name: error.name }),
  ...plain(error),
});

const credentials = (apiType: string) =>
  apiType === 'githubcopilot'
    ? {
        bearerToken: 'offline',
        bearerTokenExpiresAt: Number.MAX_SAFE_INTEGER,
        oauthAccessToken: 'account',
      }
    : { apiKey: apiType === 'huggingface' ? 'hf_offline' : 'offline' };

const lines = readFileSync(input, 'utf8').split('\n').filter(Boolean);
for (const line of lines) {
  const call = JSON.parse(line);
  replies = Array.isArray(call.reply) ? [...call.reply] : [call.reply];
  for (const [name, value] of Object.entries(call.env ?? {}))
    if (typeof value === 'string') process.env[name] = value;
    else delete process.env[name];
  state.recordedIds = 0;
  clock = START;
  calls++;
  const { apiType, options: channel, provider } = call.route;
  const events: any[] = [];
  const sent: Uint8Array[] = [];
  let thrown: any;
  let completion: any;
  const chat = async (payload: any, options: any) => {
    try {
      const runtime =
        apiType === 'vertexai'
          ? LobeVertexAI.initFromVertexAI({ ...channel, id: provider })
          : new ((baseRuntimeMap as any)[apiType] ?? (providerRuntimeMap as any)[apiType])({
              ...credentials(apiType),
              ...channel,
              // A user's own provider has no id, and a gateway would take it for a channel's.
              ...(apiType in baseRuntimeMap && { id: provider }),
            });
      const onCompletion = options.callback.onCompletion;
      const response: Response = await new ModelRuntime(runtime).chat(payload, {
        ...options,
        callback: {
          ...options.callback,
          onCompletion: async (data: any) => {
            completion = plain(data);
            await onCompletion(data);
          },
        },
      });
      const copy = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          sent.push(chunk);
          controller.enqueue(chunk);
        },
      });
      return new Response(response.body!.pipeThrough(copy), { headers: response.headers });
    } catch (error) {
      thrown = describe(error);
      throw error;
    }
  };
  const attempt = new ServerCallLlmAttempt({
    attempt: 1,
    chatPayload: call.payload,
    ctx: {
      operationId: 'op',
      stepIndex: 0,
      streamManager: { deleteStreamEvents: async () => {}, publishStreamChunk: async () => 'e' },
      userId: call.options?.user,
    },
    events: [],
    maxAttempts: 1,
    messageCount: 1,
    model: call.payload.model,
    modelRuntime: {
      chat,
      handleChatStreamError: async () => {},
    },
    onFirstChunk: () => {},
    operationLogId: 'op:0',
    provider,
    resolved: { executorMap: {}, promptManifestMap: {}, sourceMap: {}, tools: [] },
  });
  let failure: any;
  try {
    await attempt.execute();
  } catch (error) {
    failure = describe(error);
  }
  const {
    providerReportedCost: _providerReportedCost,
    toolsCalling,
    promptCache,
    ...kept
  } = attempt.snapshot();
  for (const block of Buffer.concat(sent).toString('utf8').split('\n\n').filter(Boolean)) {
    const event: any = {};
    for (const field of block.split('\n')) {
      const at = field.indexOf(': ');
      event[field.slice(0, at)] = withoutStack(field.slice(at + 2));
    }
    // A crash can cut the last event short.
    if ('data' in event) events.push(event);
  }
  print(
    JSON.stringify({
      ...(thrown ? { thrown } : { completion, events }),
      ...(failure && !thrown ? { failure } : {}),
      ...(!thrown && !failure ? { kept: { ...kept, ttlSeconds: promptCache?.ttlSeconds } } : {}),
    }) + '\n',
  );
}
process.exit(0);
