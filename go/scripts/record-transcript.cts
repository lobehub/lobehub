// Records how LobeHub reads the rows of a conversation back: the history before
// a turn, and the whole conversation once the turn added its rows.
import { createRequire } from 'node:module';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const root = path.resolve(__dirname, '../../..');
const [seed = '1', rounds = '20'] = process.argv.slice(2);
const { parse } = createRequire(path.join(root, 'package.json'))(
  path.join(root, 'packages/conversation-flow/src/index.ts'),
);

let state = Number(seed) >>> 0;
const random = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const chance = (p: number) => random() < p;
const pick = <T,>(items: T[]): T => items[Math.floor(random() * items.length)];
const int = (max: number) => Math.floor(random() * max);

let next = 0;
let clock = 1_790_000_000_000;
const row = (role: string, parentId: string | null, more: object) => ({
  id: `msg_${++next}`,
  role,
  content: pick(['', 'hello', 'text', null as any, '...']),
  createdAt: (clock += 1 + int(5000)),
  updatedAt: clock,
  parentId,
  agentId: 'agt_1',
  topicId: 'tpc_1',
  threadId: null,
  ...more,
});

const usage = () => {
  const out: any = {};
  for (const key of ['totalInputTokens', 'totalOutputTokens', 'totalTokens', 'inputCachedTokens', 'inputWriteCacheTokens1h', 'cost', 'credits'])
    if (chance(0.6)) out[key] = key === 'cost' ? int(1000) / 1e5 : int(5000);
  return out;
};
const speed = () => {
  const out: any = {};
  for (const key of ['ttft', 'duration', 'latency', 'tps']) if (chance(0.6)) out[key] = int(4000);
  return out;
};
const metadata = () => {
  const out: any = {};
  if (chance(0.6)) out.usage = usage();
  if (chance(0.5)) out.performance = speed();
  if (chance(0.3)) Object.assign(out, usage(), speed());
  if (chance(0.3)) out.finishType = pick(['stop', 'tool_calls']);
  if (chance(0.3)) out.operationId = `op_${int(3)}`;
  if (chance(0.2)) out.promptCache = { requestStartedAt: 1, ttlSeconds: 300 };
  return chance(0.15) ? null : out;
};

const turn = (parent: string | null, pending: boolean) => {
  const rows: any[] = [];
  const user = row('user', parent, chance(0.2) ? { fileList: [{ id: 'file_1', name: 'a' }] } : {});
  rows.push(user);
  let last = user.id;
  const steps = int(4);
  for (let step = 0; step <= steps; step++) {
    const calls = step < steps || pending ? 1 + int(3) : 0;
    const tools = Array.from({ length: calls }, (_, i) => ({
      id: `call_${next}_${i}`, apiName: 'run', arguments: '{}', identifier: 'tool', type: 'builtin',
    }));
    const answer: any = row('assistant', last, {
      ...pick([{ model: 'm', provider: 'p' }, { model: 'claude-n', provider: 'q' }, { model: null, provider: null }]),
      metadata: metadata(),
      reasoning: pick([null, undefined, { content: 'why' }, { content: 'why', signature: 's' }]),
      ...(calls ? { tools } : pick([{}, { tools: null }, { tools: [] }])),
      ...(chance(0.1) ? { error: { type: 'x', message: 'y' } } : {}),
      ...(chance(0.1) ? { imageList: [{ id: 'i', url: 'u', alt: 'a' }] } : {}),
      ...(chance(0.1) ? { usage: usage() } : {}),
      ...(chance(0.1) ? { performance: speed() } : {}),
      ...(chance(0.2) ? { search: null } : {}),
    });
    rows.push(answer);
    last = answer.id;
    for (const tool of tools) {
      const result = row('tool', answer.id, {
        tool_call_id: tool.id, plugin: tool,
        ...(chance(0.5) ? { pluginState: pick([null, { ok: true }]) } : {}),
        ...(chance(0.3) ? { pluginError: pick([null, { type: 'e' }]) } : {}),
        ...(chance(0.3) ? { pluginIntervention: pick([{ status: 'approved' }, { status: 'pending' }]) } : {}),
        ...(chance(0.2) ? { contentLength: int(9999) } : {}),
      });
      rows.push(result);
      last = result.id;
    }
  }
  return rows;
};

const flat = (rows: any[]) => parse(structuredClone(rows)).flatList;
const lines: string[] = [];
for (let n = 0; n < Number(rounds) * 25; n++) {
  const before: any[] = [];
  const turns = int(3);
  const approval = turns > 0 && chance(0.4);
  for (let i = 0; i < turns; i++) before.push(...turn(before.at(-1)?.id ?? null, approval && i === turns - 1));
  const change = approval
    ? { id: before.at(-1).id, change: { content: 'done', pluginState: { done: true }, pluginIntervention: { status: 'approved' } } }
    : undefined;
  const settled = before.map((r) => (r.id === change?.id ? { ...r, ...change!.change } : r));
  let rows: any[] = turn(before.at(-1)?.id ?? null, false);
  if (approval) {
    // The turn goes on after the tool it was waiting for.
    rows = rows.slice(1);
    if (rows[0]) rows[0].parentId = before.at(-1).id;
  }
  if (chance(0.3)) rows.push(...turn(rows.at(-1)?.id ?? before.at(-1)?.id ?? null, false));
  // Without a base the first row has no parent.
  lines.push(JSON.stringify({ base: before.length ? flat(before) : [], change, rows, stored: [...settled, ...rows], want: flat([...settled, ...rows]) }));
}
process.stdout.write(gzipSync(lines.join('\n') + '\n', { level: 9 }));
