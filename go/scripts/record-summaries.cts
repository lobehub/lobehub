/**
 * Records what LobeHub reads back after a summary took the place of messages.
 * The messages live in a database inside this process, written and read by
 * LobeHub's own compression repository, message query and parser. Each line has
 * the history before the turn (base), the rows of the turn, the budget of what
 * stays word for word, what is summarized, and the conversation afterwards.
 *
 *   TZ=UTC tsx --tsconfig ../tsconfig.json scripts/record-summaries.cts \
 *     <seed> <conversations> > pkg/conversationflow/testdata/summaries.jsonl.gz
 */
const { chance, int, load, maybe, pick, rounds, some } = require('./rules/kit.cts');
const { gzipSync } = require('node:zlib');

const { getTestDB } = load('packages/database/src/core/getTestDB.ts');
const { MessageModel } = load('packages/database/src/models/message/index.ts');
const { CompressionRepository } = load('packages/database/src/repositories/compression/index.ts');
const schema = load('packages/database/src/schemas/index.ts');
const { parse } = load('packages/conversation-flow/src/index.ts');
const { findCompressionCutIndex } = load('packages/agent-runtime/src/utils/compressionCutPoint.ts');
const { contextReplayMessageIds, countContextTokens } = load('packages/context-engine/src/index.ts');

const USER = 'user_1';
const AGENT = 'agt_1';
let serial = 0;
const id = (prefix: string) => `${prefix}_${String(++serial).padStart(7, '0')}`;
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
let clock = Date.parse('2026-01-02T03:04:05.006Z');
/** Rows written together can share a millisecond, but an answer takes longer. */
const tick = (role: string) => new Date((clock += role !== 'assistant' && chance(0.25) ? 0 : 1 + int(90_000)));

const words = (max: number) => some(max, () => pick(['hello', 'the', 'file', '中文', '😀', '<b>', '"q"', 'line\n'])).join(' ');
const text = () => pick([words(8), words(60), words(8), '', '...']);
const TOOLS = [
  ['lobe-activator', 'activateTools'], ['lobe-activator', 'other'], ['builtin-skills', 'activateSkill'], ['builtin-skills', 'readReference'], ['lobe-skills', 'activateSkill'],
  ['lobe-skills', 'activateTools'], ['lobe-agent', 'createTodos'], ['lobe-local-system', 'readFile'], ['plugin', 'activateSkill'],
];
const states = () =>
  pick([undefined, null, {}, { todos: { items: [] } }, { todos: null }, { activatedTools: [{ identifier: 'a' }] }, { name: 'skill', nested: { todos: [] } }, { items: [1, 'x'] }]);

const conversation = async (db: any, lines: string[]) => {
  const topicId = id('tpc');
  await db.insert(schema.topics).values({ agentId: AGENT, id: topicId, userId: USER });
  const model = new MessageModel(db, USER);
  const repository = new CompressionRepository(db, USER);
  let threadId: string | undefined;
  let last: string | undefined;
  let operationId: string;
  // The supervisor of a group marks its first step, or in older rows every step.
  const supervises = chance(0.85) ? 'no' : pick(['first', 'always']);
  let marks = false;

  const insert = async (role: string, more: any = {}, plugin?: any) => {
    const createdAt = tick(role);
    const row = { agentId: AGENT, content: text(), createdAt, id: id('msg'), parentId: last ?? null, role, threadId: threadId ?? null, topicId, updatedAt: createdAt, userId: USER, ...more };
    await db.insert(schema.messages).values(row);
    if (plugin) await db.insert(schema.messagePlugins).values({ ...plugin, id: row.id, userId: USER });
    return row.id;
  };
  const question = async () => {
    marks = supervises !== 'no';
    last = await insert('user', maybe({ metadata: () => pick([{ selectedToolIds: ['a'] }, {}]) }, 0.2));
  };
  /** One request with the calls it makes and their results. */
  const step = async (calls: number) => {
    const tools = Array.from({ length: calls }, () => {
      const [identifier, apiName] = pick(TOOLS);
      return { apiName, arguments: '{"a":1}', id: id('call'), identifier, type: pick(['builtin', 'default']) };
    });
    const usage = maybe({ cost: () => int(1000) / 1e5, totalInputTokens: () => int(5000), totalOutputTokens: () => int(500), totalTokens: () => int(5000) });
    const answer = await insert('assistant', {
      favorite: chance(0.05), ...pick([{ model: 'm', provider: 'p' }, { model: 'claude-n', provider: 'q' }]), ...(calls && { tools }),
      ...maybe({ metadata: () => ({ ...(marks && { isSupervisor: true, orchestrationRole: 'supervisor' }), ...maybe({ finishType: () => 'stop', operationId: () => operationId, performance: () => maybe({ duration: () => int(4000), latency: () => int(4000), tps: () => int(90), ttft: () => int(900) }) }) }), reasoning: () => ({ content: words(9) }), usage: () => usage }),
      ...maybe({ error: () => ({ message: 'y', type: 'x' }) }, 0.05),
    });
    last = answer;
    marks &&= supervises === 'always';
    for (const { id: toolCallId, ...tool } of tools) {
      // A stopped answer can leave a call without a result.
      if (chance(0.04)) continue;
      last = await insert('tool', { parentId: answer }, { ...tool, state: states(), toolCallId, ...maybe({ error: () => ({ type: 'e' }), intervention: () => ({ status: 'approved' }) }, 0.15) });
    }
  };
  const read = async () => json(await model.query({ agentId: AGENT, skipCompressedMembers: true, threadId, topicId }));
  const flat = (rows: any[]) => json(parse(structuredClone(rows), undefined, { threadId }).flatList);

  /** What the turn sees: its history as LobeHub sends it, and its own rows. */
  let known = new Set<string>();
  let base: any[] = [];
  const begin = async () => {
    operationId = id('op');
    const rows = await read();
    base = flat(rows);
    known = new Set(rows.map((row: any) => row.id));
  };

  /** The selection of the compress_context step. */
  const compress = async () => {
    const all = await read();
    const messages = flat(all);
    const user = messages.length > 1 ? messages.findLast((message: any) => message.role === 'user') : undefined;
    const visible = new Set(contextReplayMessageIds(messages));
    const inConversation = (row: any) => (row.threadId ?? null) === (threadId ?? null);
    const shown = all.filter((row: any) => (row.role === 'compressedGroup' || inConversation(row)) && (visible.has(row.id) || (row.role === 'tool' && visible.has(row.parentId))));
    const sources = shown.filter((row: any) => row.role === 'compressedGroup' && row.threadId !== undefined && inConversation(row)).map((row: any) => row.id);
    const rows = shown.filter((row: any) => row.role !== 'compressedGroup');
    const sizes = countContextTokens({ messages: rows, options: { driftMultiplier: 1 } }).messages.map((message: any) => message.total);
    // Mostly just enough to keep some of the last rows.
    const keep = chance(0.2) ? 0 : sizes.slice(int(sizes.length + 1)).reduce((sum: number, size: number) => sum + size, 0);
    const cut = findCompressionCutIndex(rows, keep);
    const messageIds = rows.slice(0, cut).filter((row: any) => row.id !== user?.id).map((row: any) => row.id);
    if (messageIds.length + sources.length === 0) return;

    const metadata = maybe({ resources: () => ({ files: ['/a'] }), withheldDocumentReads: () => ['doc_1'] }, 0.3);
    const content = `summary ${serial}`;
    const groupId = await repository.createCompressionGroup({ content: '...', id: id('mg'), messageIds, metadata, sourceGroupIds: sources, threadId, topicId });
    await repository.finalizeCompressionGroup({ content, groupId, sourceGroupIds: sources, threadId, topicId });
    const want = flat(await read());
    lines.push(JSON.stringify({
      base, group: { content, id: groupId, metadata: Object.keys(metadata).length > 0 ? metadata : null, threadId: threadId ?? null, topicId, updatedAt: new Date() },
      keep, members: messageIds, rows: all.filter((row: any) => !known.has(row.id)), sources, want,
    }));
    base = want;
    known = new Set(all.map((row: any) => row.id));
    known.add(groupId);
  };

  for (let turn = 0, turns = 1 + int(5); turn < turns; turn++) {
    const branches = !threadId && last && chance(0.12);
    if (branches) {
      threadId = id('thd');
      await db.insert(schema.threads).values({ id: threadId, sourceMessageId: last, topicId, type: pick(['continuation', 'standalone']), userId: USER });
    }
    await begin();
    if (turn === 0 || branches || chance(0.95)) await question();
    if (chance(0.3)) await begin();
    const opens = chance(0.4);
    for (let steps = int(5), n = 0; n < steps; n++) {
      await step(chance(opens && n === 0 ? 0.8 : 0.1) ? 0 : 1 + int(3));
      // A message the person sent while the agent was working.
      if (chance(0.08)) await question();
      if (chance(0.25)) await compress();
    }
    if (chance(0.9)) await step(0);
    if (chance(0.15)) await compress();
  }
};

(async () => {
  const db = await getTestDB();
  await db.insert(schema.users).values({ id: USER });
  await db.insert(schema.agents).values({ id: AGENT, userId: USER });
  const lines: string[] = [];
  for (let n = 0; n < rounds; n++) await conversation(db, lines);
  process.stdout.write(gzipSync(lines.join('\n') + '\n', { level: 9 }), () => process.exit(0));
})().catch((error) => {
  process.stderr.write(`${error.stack}\n${error.cause ?? ''}\n`);
  process.exit(1);
});
