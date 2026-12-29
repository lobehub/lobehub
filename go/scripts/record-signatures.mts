/**
 * Records how the AWS SDK signs Bedrock requests, with made-up credentials and
 * a fixed clock.
 *
 *   tsx loop/scripts/record-signatures.mts > signatures.jsonl
 */
import path from 'node:path';

const state = globalThis as any;
state.recordRoot = path.resolve(import.meta.dirname, '../../..');
const { BedrockRuntimeClient, InvokeModelWithResponseStreamCommand } = await import('./offline-sdks.cts');
let request: any;
state.recordRequest = (sent: any) => {
  request = sent;
  throw Object.assign(new Error('recorded'), { $metadata: {} });
};
const RealDate = Date;
const now = RealDate.UTC(2026, 0, 2, 3, 4, 5);
globalThis.Date = class extends RealDate {
  constructor(...args: any[]) {
    super(...((args.length > 0 ? args : [now]) as []));
  }
  static now() {
    return now;
  }
} as DateConstructor;

crypto.randomUUID = () => '00000000-0000-4000-8000-000000000000';
const MODELS = ['us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'arn:aws:bedrock:us-east-1:1:profile/a b~c', 'm(1)*'];
for (const [i, region] of ['us-east-1', 'eu-west-1', 'cn-north-1', 'us-gov-west-1'].entries())
  for (const [j, modelId] of MODELS.entries()) {
    const credentials = {
      accessKeyId: 'offline-id',
      secretAccessKey: `offline-secret-${i}`,
      ...(j % 2 && { sessionToken: 'offline/token+=' }),
    };
    const { accessKeyId, secretAccessKey, sessionToken } = { sessionToken: undefined, ...credentials };
    const body = ['{}', '{"text":"你好 🌍"}', ''][(i + j) % 3];
    const client = new BedrockRuntimeClient({ credentials, maxAttempts: 1, region });
    await client
      .send(new InvokeModelWithResponseStreamCommand({ accept: 'application/json', body, contentType: 'application/json', modelId }))
      .catch(() => {});
    const { headers, hostname, method, path: target } = request;
    process.stdout.write(
      JSON.stringify({
        kind: 'signature',
        input: {
          body, credentials: { accessKeyId, secretAccessKey, sessionToken }, method, now, region, url: `https://${hostname}${target}`,
          headers: Object.fromEntries(Object.entries(headers).filter(([name]) => !/^(authorization|user-agent)$/i.test(name))),
        },
        output: headers.authorization,
      }) + '\n',
    );
  }
