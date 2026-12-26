/**
 * Records how LobeHub's GitHub Copilot runtime gets its token and calls again
 * after a refusal: every request, how long it waits and what comes out.
 *
 *   tsx loop/scripts/record-copilot.mts > copilot.jsonl
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '../../..');
const load = (file: string) => import(pathToFileURL(path.resolve(root, file)).href);

interface Reply {
  body: string;
  retryAfter?: string;
  status: number;
  statusText?: string;
}
const NOW = 1_766_491_724_000;
let clock = NOW;
Date.now = () => clock;
const waits: number[] = [];
const setTimer = globalThis.setTimeout;
globalThis.setTimeout = ((run: () => void, wait = 0, ...rest: any[]) => {
  if (wait < 1000 || wait > 10_000) return setTimer(run, wait, ...rest);
  waits.push(wait);
  clock += wait;
  return setTimer(run, 0);
}) as typeof setTimeout;

let tokens: Reply[] = [];
let chats: Reply[] = [];
const requests: string[][] = [];
globalThis.fetch = (async (target: any, init: any) => {
  const headers = new Headers(init?.headers);
  const exchange = String(target).includes('copilot_internal');
  requests.push([init?.method, String(target), headers.get('authorization')!, ...(exchange ? [headers.get('accept')!, headers.get('user-agent')!] : [])]);
  const answers = exchange ? tokens : chats;
  const reply = answers.length > 1 ? answers.shift()! : answers[0];
  if (!reply.status) throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:443') });
  return new Response(reply.body, {
    headers: { 'content-type': exchange || reply.status !== 200 ? 'application/json' : 'text/event-stream', 'x-should-retry': 'false',
      ...(reply.retryAfter && { 'retry-after': reply.retryAfter }) },
    status: reply.status, statusText: reply.statusText,
  });
}) as typeof fetch;
const print = process.stdout.write.bind(process.stdout);
console.log = console.warn = console.error = console.info = console.debug = () => {};

const { LobeGithubCopilotAI } = await load('packages/model-runtime/src/providers/githubCopilot/index.ts');

const token = (seconds: number, name = 'one'): Reply => ({ body: JSON.stringify({ expires_at: NOW / 1000 + seconds, token: name }), status: 200 });
const said = (status: number, message = 'no'): Reply => ({ body: JSON.stringify({ error: { message } }), status });
const answer: Reply = { body: 'data: {"id":"c","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', status: 200 };
const good = [token(1800, 'one'), token(1800, 'two')];
/** A Copilot token kept from an earlier login. */
const kept = (seconds: number, oauth?: string) => ({
  bearerToken: 'kept', bearerTokenExpiresAt: NOW + seconds * 1000, oauthAccessToken: oauth,
});
const refused: Reply = { body: '', status: 0 };
const CASES: { account?: ReturnType<typeof kept>; calls?: number; chats: Reply[]; tokens: Reply[] }[] = [
  { calls: 2, chats: [answer], tokens: good },
  { calls: 2, chats: [answer], tokens: [token(300), token(1800, 'two')] },
  { calls: 2, chats: [answer], tokens: [token(301), token(1800, 'two')] },
  { chats: [answer], tokens: [said(401)] },
  { chats: [answer], tokens: [said(403)] },
  { chats: [answer], tokens: [{ ...said(500), statusText: 'Internal Server Error' }] },
  { chats: [answer], tokens: [said(429)] },
  { chats: [answer], tokens: [{ body: '{}', status: 200 }] },
  { chats: [answer], tokens: [{ body: '{"token":"x","expires_at":"soon"}', status: 200 }] },
  { chats: [answer], tokens: [{ body: '{"token":"","expires_at":1}', status: 200 }] },
  { chats: [answer], tokens: [{ body: 'null', status: 200 }] },
  { chats: [answer], tokens: [{ body: '<html>', status: 200 }] },
  { chats: [answer], tokens: [{ body: '', status: 0 }] },
  { calls: 2, chats: [answer], tokens: [said(401), ...good] },
  { chats: [said(401), answer], tokens: good },
  { chats: [said(401), said(401)], tokens: good },
  { chats: [said(401), answer], tokens: [token(1800), said(401)] },
  { chats: [said(429), answer], tokens: good },
  { chats: [said(429)], tokens: good },
  { chats: [said(429), said(401), said(429), said(429), answer], tokens: good },
  { chats: [said(429), said(401), said(429), said(429), said(429), answer], tokens: good },
  { chats: [said(401), said(429), said(429), said(429), said(500), answer], tokens: good },
  { chats: [said(429), said(500), answer], tokens: good },
  { chats: [said(403)], tokens: good },
  { chats: [said(500)], tokens: good },
  { chats: [{ ...said(429), retryAfter: '600' }, { ...said(429), retryAfter: '3' }, answer], tokens: good },
  { chats: [refused], tokens: good },
  { account: kept(301), calls: 2, chats: [answer], tokens: good },
  { account: kept(300), chats: [answer], tokens: good },
  { account: kept(301, 'oauth-10000001'), chats: [said(401), answer], tokens: good },
  { account: kept(300, 'oauth-10000002'), chats: [answer], tokens: good },
  { account: kept(301, ''), chats: [said(401), answer], tokens: good },
  { account: kept(300, ''), chats: [answer], tokens: good },
];
for (const [index, item] of CASES.entries()) {
  requests.length = waits.length = 0;
  clock = NOW;
  tokens = [...item.tokens];
  chats = [...item.chats];
  // Tokens are kept for the whole process by the end of the key.
  const account = item.account ?? kept(0);
  const key = account.oauthAccessToken ?? `github-${String(index).padStart(8, '0')}`;
  const results: any[] = [];
  for (let call = 0; call < (item.calls ?? 1); call++) {
    try {
      const runtime = new LobeGithubCopilotAI({ apiKey: key, ...account });
      const response: Response = await runtime.chat({
        messages: [{ content: 'hi', role: 'user' }], model: 'gpt-4.1',
      } as any);
      results.push(await response.text());
    } catch (error: any) {
      const cause = error.error;
      results.push({
        failure: JSON.parse(JSON.stringify(error, (name, value) => (name === 'stack' ? undefined : value))),
        thrown: cause instanceof Error ? [cause.name, cause.message] : undefined,
      });
    }
  }
  // The library asks again when nobody answers. That is not Copilot's own rule.
  const asked = item.chats[0] === refused ? requests.slice(0, 2) : requests;
  print(JSON.stringify({ ...item, key, requests: asked, results, waits }) + '\n');
}
