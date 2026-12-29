/**
 * Runs whole turns on the agent runtime of LobeHub and prints one line for each:
 * what cmd/replay-turn needs to run it again, every request that was sent, and
 * the rows that were left. loop/scripts/record-turns.sh calls it.
 *   record-turns.cts <seed> <conversations> [name of the only scenarios to run]
 * Without a number of conversations it runs the list of scenarios, else random ones.
 */
const w = require('./turns/world.cts');
const { chance, int, pick, some } = require('./rules/kit.cts');
const { AGENT, Conversation, GROUP, MEMBER, setWindow } = require('./turns/turn.cts');
const { generateToolsFromManifest } = w.load('packages/context-engine/src/engine/tools/utils.ts');

type Any = any;
const [, , seed, count, only] = process.argv;
/** Seeds from 700 on also have prompts that are not stored. The others stay what they were. */
const unsaved = Number(seed) >= 700;

// --- tools -----------------------------------------------------------------------
const text = (description: string) => ({ description, type: 'string' });
const params = (properties: Any, required: string[] = []) => ({ properties, required, type: 'object' });
const manifests: Record<string, Any> = {
  'files': {
    api: [
      { description: 'Reads a file', name: 'read', parameters: params({ limit: { type: 'number' }, path: text('Where it is') }, ['path']), readOnly: true },
      { description: 'Writes a file', name: 'write', parameters: params({ path: text('Where it goes'), text: text('What it says') }, ['path', 'text']), serializeBy: 'path' },
      { description: 'Removes a file', humanIntervention: 'required', name: 'remove', parameters: params({ path: text('Where it is') }, ['path']) },
    ],
    identifier: 'files', meta: { description: 'Works with files', title: 'Files' }, systemRole: 'Read a file before you change it.', type: 'builtin',
  },
  'mail': {
    api: [
      { description: 'Sends a letter', name: 'send', ordered: true, parameters: params({ to: text('Who gets it') }, ['to']) },
      { description: 'Finds letters', maxCallsPerOperation: 3, name: 'find', parameters: params({ query: text('Words in it') }) },
    ],
    identifier: 'mail', meta: { description: 'Letters', title: 'Mail' }, type: 'builtin',
  },
  'weather-service': {
    api: [{ description: 'Weather of a place', name: 'get-current-weather-of-a-place-with-a-rather-long-name', parameters: { properties: { place: { type: 'string' } }, type: 'object' } }],
    identifier: 'weather-service', meta: { title: 'Weather' }, type: 'mcp',
  },
  'dice': { api: [{ description: 'Rolls dice', name: 'roll', parameters: params({}) }], identifier: 'dice', meta: { title: 'Dice' }, type: 'default' },
  'calendar': {
    api: [{ description: 'Lists the events of a day', name: 'list', parameters: params({ day: text('A date') }) }, { description: 'Adds an event', name: 'add', parameters: params({ title: text('Its name') }, ['title']) }],
    identifier: 'calendar', meta: { description: 'Events', title: 'Calendar' }, systemRole: 'Dates are written like 2026-01-05.', type: 'builtin',
  },
  'notes': { api: [{ description: 'Adds a note', name: 'add', parameters: params({ text: text('The note') }, ['text']) }], identifier: 'notes', meta: { title: 'Notes' }, type: 'mcp' },
  'lobe-agent': {
    api: [
      { description: 'Creates todos', name: 'createTodos', parameters: params({ adds: { items: { type: 'string' }, type: 'array' } }) },
      { description: 'Changes todos', name: 'updateTodos', parameters: params({ operations: { items: { type: 'object' }, type: 'array' } }, ['operations']) },
      { description: 'Drops todos', name: 'clearTodos', parameters: params({ mode: { enum: ['completed', 'all'], type: 'string' } }) },
    ],
    identifier: 'lobe-agent', meta: { title: 'Agent' }, type: 'builtin',
  },
  'lobe-activator': {
    api: [{ description: 'Activates tools', name: 'activateTools', parameters: params({ identifiers: { items: { type: 'string' }, type: 'array' } }, ['identifiers']) }],
    identifier: 'lobe-activator', meta: { title: 'Activator' }, systemRole: 'More tools can be activated.', type: 'builtin',
  },
  'lobe-user-interaction': {
    api: [{ description: 'Asks the user', humanIntervention: 'always', name: 'askUserQuestion', parameters: params({ questions: { items: { type: 'object' }, type: 'array' } }, ['questions']) }],
    identifier: 'lobe-user-interaction', meta: { title: 'Questions' }, type: 'builtin',
  },
};
const later = ['calendar', 'notes'];
const toolSetOf = (ids: string[], activatable: string[] = []) => {
  const enabled = ids.filter((id) => !activatable.includes(id));
  return {
    activatableToolIds: activatable,
    enabledToolIds: enabled,
    executorMap: {},
    manifestMap: Object.fromEntries(ids.map((id) => [id, manifests[id]])),
    sourceMap: Object.fromEntries(ids.map((id) => [id, manifests[id].type === 'mcp' ? 'mcp' : 'builtin'])),
    tools: enabled.flatMap((id) => generateToolsFromManifest(manifests[id])),
  };
};

// --- models ------------------------------------------------------------------------
const models: Record<string, { apiMode?: string; model: string; provider: string; small: string }[]> = {
  anthropic: [{ model: 'claude-sonnet-5-6', provider: 'anthropic', small: 'claude-haiku-5-5' }, { model: 'claude-sonnet-4-5-20250929', provider: 'anthropic', small: 'claude-haiku-5-5' }],
  chat: [{ apiMode: 'chatCompletion', model: 'gpt-4.1-mini', provider: 'openai', small: 'gpt-4.1-nano' }, { model: 'deepseek-v4-pro', provider: 'deepseek', small: 'deepseek-v4-flash' }],
  google: [{ model: 'gemini-3.5-flash', provider: 'google', small: 'gemini-3-flash-preview' }],
  responses: [{ apiMode: 'responses', model: 'gpt-5.4', provider: 'openai', small: 'gpt-5.4-mini' }],
};

// --- what models and tools say --------------------------------------------------------
const words = 'the quick brown fox jumps over a lazy dog 春眠 不觉晓 "quoted" \\slash\\ <b>&amp;</b> `code` 👩‍👩‍👧 {{time}} line\nbreak tab\tstop'.split(' ');
const phrase = (max: number) => some(max, () => pick(words)).join(' ') || 'fine';
const long = (length: number) => { let out = ''; while (out.length < length) out += `${phrase(12)}. `; return out.slice(0, length); };
const argsOf = (name: string): Any => {
  if (name.includes('createTodos')) return { adds: some(3, () => phrase(3)) };
  if (name.includes('updateTodos')) return { operations: [{ index: 0, type: pick(['complete', 'remove', 'processing']) }] };
  if (name.includes('activateTools')) return { identifiers: chance(0.8) ? [pick([...later, 'files', 'ghost'])] : later };
  if (name.includes('askUser')) return { questions: [{ header: 'H', options: [{ description: 'one', label: 'A' }, { description: 'two', label: 'B' }], question: phrase(5) }] };
  if (name.includes('write')) return { path: pick(['a.txt', 'b.txt']), text: phrase(20) };
  if (name.includes('read') || name.includes('remove')) return { path: pick(['a.txt', 'b.txt', '春.txt']), ...(chance(0.2) && { limit: 1.5 }) };
  if (name.includes('send')) return { to: pick(['ann', 'bob']) };
  if (name.includes('find')) return { query: phrase(2) };
  return chance(0.5) ? {} : { place: phrase(2) };
};
/** Not `null`: LobeHub's check of the call throws on it and the turn ends. */
const broken = ['', '{', '{"path":"a.txt"', '{"path":"a.txt","text":"half', 'nonsense', '[1]', '"text"', '{"path":1,}', '{}{}', '{"path":"a.txt"}{"path":"b.txt"}', '{}'];
let calls = 0;
const call = (name: string, args: Any = argsOf(name)) => ({ args: typeof args === 'string' ? args : JSON.stringify(args), id: `call_${(calls += 1)}`, name });
const usage = (input = 200 + int(4000), output = 1 + int(400)) => ({ cached: chance(0.3) ? int(input) : 0, input, output });

const todosOf = (items: Any[]) => ({ items, updatedAt: new Date().toISOString() });
/** Tools that keep their own small world, one for each conversation. */
const toolbox = () => {
  let todos: Any[] = [];
  return (own: Any = {}) => async ({ apiName, arguments: args, identifier }: Any) => {
    const given = own[apiName] ?? own.any;
    if (given) return { executionTime: 0, success: true, ...(typeof given === 'function' ? given(args) : given) };
    const parsed = (() => { try { return JSON.parse(args) ?? {}; } catch { return {}; } })();
    const ok = (content: string, state?: Any) => ({ content, executionTime: 0, state, success: true });
    if (identifier === 'lobe-agent') {
      if (apiName === 'createTodos') todos = [...todos, ...(parsed.adds ?? []).map((said: string) => ({ status: 'todo', text: said }))];
      else if (apiName === 'clearTodos') todos = [];
      else todos = todos.map((item, index) => (index === 0 ? { ...item, status: 'completed' } : item));
      return ok(`${todos.length} todos`, { createdItems: [], todos: todosOf(todos) });
    }
    if (identifier === 'lobe-activator') {
      const found = (parsed.identifiers ?? []).filter((id: string) => later.includes(id));
      return ok(`Activated: ${found.join(', ')}`, {
        activatedTools: found.map((id: string) => ({ apiCount: manifests[id].api.length, identifier: id, name: manifests[id].meta.title })),
        alreadyActive: [], notFound: (parsed.identifiers ?? []).filter((id: string) => !later.includes(id)),
      });
    }
    if (own.steady) return ok(`${identifier} ${apiName} says ${args}`);
    const luck = int(10);
    if (luck === 0) return { content: pick(['', 'It broke.']), error: { body: { why: phrase(3) }, message: 'It broke.', type: 'PluginServerError' }, executionTime: 0, success: false };
    if (luck === 1) return ok('');
    if (luck === 2) return ok(long(pick([3000, 30_000])), { size: 1 });
    return ok(phrase(30), chance(0.5) ? { n: int(9), note: null, path: 'a.txt' } : undefined);
  };
};

// --- conversations ---------------------------------------------------------------------
let made = 0;
type Turn = Partial<Record<'approval' | 'batch' | 'chatConfig' | 'decide' | 'maxSteps' | 'meanwhile' | 'member' | 'params' | 'pause' | 'pictures' | 'prompt' | 'reply' | 'steps' | 'stopAt' | 'summaries' | 'tools' | 'trigger' | 'unsaved', Any>>;
interface Talk { activatable?: string[]; env?: Any; group?: boolean; model: Any; name: string; systemRole?: string; tools?: string[]; turns: Turn[]; window?: number; zone?: string }

let db: Any;
const converse = async (talk: Talk) => {
  const topic = `tpc_${seed}_${(made += 1)}`;
  const { apiMode, model, provider, small } = talk.model;
  const restore = await setWindow(model, provider, talk.window);
  const own = toolbox();
  const conversation = await Conversation.open(db, topic, talk.group);
  try {
    for (const [index, turn] of talk.turns.entries()) {
      const steps = [...(turn.steps ?? [])];
      const summaries = [...(turn.summaries ?? [])];
      const recorded = await conversation.turn({
        apiMode, approval: turn.approval, batch: turn.batch,
        chatConfig: turn.chatConfig, decide: turn.decide, env: talk.env, id: `op_${seed}_${made}_${index + 1}`, maxSteps: turn.maxSteps,
        meanwhile: turn.meanwhile, member: turn.member, model: { model, provider }, name: `${talk.name}-${index + 1}`, params: turn.params, pause: turn.pause, pictures: turn.pictures, prompt: turn.prompt ?? phrase(10), stopAt: turn.stopAt,
        reply: (ask: Any) => {
          if (ask.kind === 'summary') return summaries.shift() ?? { text: `They spoke. ${phrase(20)}`, usage: usage() };
          const next = steps.shift() ?? turn.reply?.(ask) ?? { text: `Done. ${phrase(8)}` };
          return { usage: usage(), ...next };
        },
        summarizer: { model: small, provider }, systemRole: talk.systemRole ?? 'Be brief. It is {{time}}.', tool: own(turn.tools), trigger: turn.trigger, unsaved: turn.unsaved,
        toolSet: toolSetOf(talk.tools ?? ['files'], talk.activatable), zone: talk.zone ?? 'Asia/Tokyo',
      });
      process.stdout.write(`${JSON.stringify(recorded)}\n`);
    }
  } catch (error: Any) {
    process.stderr.write(`RECORDER ${talk.name}: ${error.stack}\n`);
  } finally {
    restore();
  }
};

const read = 'files____read____builtin';
const write = 'files____write____builtin';
const remove = 'files____remove____builtin';
const ask = 'lobe-user-interaction____askUserQuestion____builtin';
const says = (said: string, ...made: Any[]) => ({ text: said, tools: made });
const manual = { approvalMode: 'manual' };
const every = (decide: (row: Any, index: number) => Any) => (rows: Any[]) => rows.map((row, index) => ({ call: row.plugin.toolCallId, row: row.id, ...decide(row, index) }));

const reads = (n: number) => Array.from({ length: n }, (_, i) => says(`Step ${i}.`, call(read, { path: `${i}.txt` })));
/** Some history, with calls in it. */
const talked = (): Turn[] => [{ steps: [says('Looking.', call(read)), says('', call(write), call(read))] }, { steps: reads(1) }, {}, {}];
const limited = (historyCount: number) => ({ enableHistoryCount: true, historyCount });

const scenarios: Record<string, () => Omit<Talk, 'model' | 'name'>> = {
  tools: () => ({ tools: ['files', 'dice', 'weather-service'], turns: [
    { steps: [says('Looking.', call(read)), { thinking: 'Now write.', tools: [call(write)] }, says('Dice too.', call('dice____roll'))] }, { steps: [says('', call(read, '{"path":"a.txt"}'))] }, {},
  ] }),
  parallel: () => ({ tools: ['files', 'mail'], turns: [
    { steps: [says('All at once.', call(read), call(write, { path: 'a.txt', text: '1' }), call(write, { path: 'a.txt', text: '2' }), call('mail____send____builtin'), call('mail____send____builtin'))] }, {},
  ] }),
  failing: () => ({ turns: [
    { steps: [says('', call(read)), says('', call(write))], tools: { read: { content: '', error: { message: 'Not there', type: 'PluginServerError' }, success: false }, write: { content: 'No room', error: { message: 'No room' }, success: false } } }, {},
  ] }),
  unknown: () => ({ tools: ['files', 'mail'], turns: [
    { steps: [says('', call('files____readFile____builtin', {}), call('nothing', {}), call(read)), says('', call('read', { path: 'a.txt' })), says('', call('ghost____do____builtin', {}))] }, {},
  ] }),
  arguments: () => ({ turns: [{ steps: broken.slice(0, 6).map((args) => says('', call(read, args))) }, { steps: broken.slice(6).map((args) => says('', call(write, args))) }, {}] }),
  repeats: () => ({ turns: [{ reply: ({ n }: Any) => (n < 24 ? says('', call(read, '{"path":"a.txt"}')) : undefined), tools: { read: { content: 'the same' } } }, {}] }),
  // The error only differs in its numbers, and the arguments differ each time.
  stuck: () => {
    let version = 0;
    const changed = () => ({ content: '', error: { message: `The file changed\n since version ${version += 7}` }, success: false });
    return { tools: ['files', 'dice'], turns: [
      { steps: [says('', call(write)), says('', call(write), call(write)), says('', call(write)), says('', call(write), call('dice____roll')), ...Array.from({ length: 4 }, (_, i) => says('', call(write, { path: `${i}.txt`, text: 'x' })))], tools: { write: changed } },
      { reply: ({ n }: Any) => (n < 24 ? says('', call(write, { path: `${n}.txt`, text: 'x' })) : undefined), tools: { write: changed } }, {},
    ] };
  },
  // A result counts as known when only the last digits of a measure changed, or when an earlier one was the same.
  polling: () => {
    let looks = 0;
    return { turns: [{
      reply: ({ n }: Any) => (n < 24 ? says('', call(read, { command: 'load', description: `Look ${n}`, path: 'load' })) : undefined),
      tools: { read: () => ({ content: `load 3.0${(looks += 1) % 4}7 on host ${looks % 3}` }) },
    }, {}] };
  },
  burst: () => ({ turns: [{ steps: [says('', ...Array.from({ length: 55 }, (_, i) => call(read, { path: `${i}.txt` })))], tools: { steady: true } }, {}] }),
  budget: () => ({ tools: ['mail'], turns: [{ steps: Array.from({ length: 6 }, (_, i) => says('', call('mail____find____builtin', { query: `${i}` }))), tools: { steady: true } }, {}] }),
  todos: () => ({ tools: ['files', 'lobe-agent'], turns: [
    { steps: [says('', call('lobe-agent____createTodos____builtin', { adds: ['one', 'two'] })), ...Array.from({ length: 12 }, (_, i) => says(`${i}`, call(read, { path: `${i}.txt` }))), says('', call('lobe-agent____updateTodos____builtin'))], tools: { steady: true } },
    { steps: [says('', call(read)), says('', call('lobe-agent____clearTodos____builtin', {}))] }, {},
  ] }),
  activation: () => ({ activatable: later, tools: ['files', 'lobe-activator', 'dice', ...later], turns: [
    { steps: [says('', call('lobe-activator____activateTools____builtin', { identifiers: ['calendar'] })), says('', call('calendar____list____builtin', { day: '2026-01-05' })), says('', call('lobe-activator____activateTools____builtin', { identifiers: ['notes', 'ghost'] }), call(read)), says('', call('notes____add____mcp', { text: 'x' }))] },
    { steps: [says('', call('calendar____add____builtin', { title: 'x' }))] }, {},
  ] }),
  compression: () => ({ turns: [{ steps: [says('', call(read)), says('', call(read)), says('', call(read)), says('', call(read)), says('', call(read)), says('', call(read))], tools: { read: () => ({ content: long(9000) }) } }, {}, {}], window: 24_000 }),
  'compression-cold': () => ({ turns: [
    { steps: [says('', call(read), call(write)), says('', call(read))], tools: { read: () => ({ content: long(9000) }) } }, { pause: 7_200_000, prompt: long(20_000), steps: [says('', call(read))] }, {},
  ], window: 24_000 }),
  // The answer stays word for word, and nothing is worth a summary, unless the empty answer after it counts.
  'compression-edge': () => ({ systemRole: 'Be brief. '.repeat(1700), turns: [{ prompt: 'one word more '.repeat(1430), steps: [{ text: 'It is.', usage: { cached: 0, input: 9000, output: 1790 } }] }, { prompt: 'Go on.' }], window: 23_910 }),
  'compression-fails': () => ({ turns: [
    { steps: [says('', call(read)), says('', call(read)), says('', call(read)), says('', call(read)), says('', call(read))], summaries: [{ refuse: { body: { error: { message: 'bad summary', type: 'invalid_request_error' } }, status: 400 }, usage: usage() }], tools: { read: () => ({ content: long(9000) }) } }, {},
  ], window: 24_000 }),
  'compression-empty': () => ({ turns: [
    { steps: [says('', call(read)), says('', call(read)), says('', call(read)), says('', call(read)), says('', call(read))], summaries: [{ text: '', usage: usage() }, { text: ' ', usage: usage() }, { text: '', usage: usage() }], tools: { read: () => ({ content: long(9000) }) } }, {},
  ], window: 24_000 }),
  closing: () => ({ turns: [{ maxSteps: 3, reply: ({ kind }: Any) => (kind === 'closing' ? { text: 'That is all.' } : says('', call(read))) }, { maxSteps: 1 }, {}] }),
  steer: () => ({ turns: [
    { meanwhile: ({ turn }: Any) => (turn === 1 ? [{ steer: 'Use b.txt' }] : turn === 3 ? [{ steer: 'And quickly' }, { steer: 'Please' }] : []), steps: [says('', call(read)), says('', call(read))] },
    { meanwhile: ({ turn }: Any) => (turn === 1 ? [{ steer: 'One more thing' }] : []) }, {},
  ] }),
  'steer-approved': () => ({ turns: [
    { approval: manual, decide: every(() => ({ approve: true })), meanwhile: ({ phase }: Any) => (phase === 'human_approved_tool' ? [{ steer: 'Only the old ones' }] : []), steps: [says('May I?', call(remove))] }, {},
  ] }),
  stop: () => ({ turns: [
    { steps: [says('Reading.', call(read), call(write))], stopAt: ({ apiName }: Any) => apiName === 'read' }, { meanwhile: ({ turn }: Any) => (turn === 2 ? [{ stop: true }] : []), steps: [says('Reading.', call(read))] },
    { approval: manual, decide: every(() => ({ approve: false, reason: 'Keep it' })), meanwhile: ({ turn }: Any) => (turn === 2 ? [{ stop: true }] : []), steps: [says('May I?', call(remove))] }, {},
  ] }),
  approve: () => ({ turns: [{ approval: manual, decide: every(() => ({ approve: true })), steps: [says('May I?', call(remove)), says('', call(read), call(remove), call(remove))] }, {}] }),
  reject: () => ({ turns: [
    { approval: manual, decide: every(() => ({ approve: false, reason: 'Keep it' })), steps: [says('May I?', call(remove))] }, { approval: manual, decide: every(() => ({ approve: false })), steps: [says('', call(remove))] },
    { approval: manual, decide: every((_, index) => ({ approve: index > 0, ...(index === 0 && { reason: 'Not this one' }) })), steps: [says('', call(remove), call(remove), call(read))] }, {},
  ] }),
  answer: () => ({ tools: ['files', 'lobe-user-interaction'], turns: [
    { approval: manual, decide: every(() => ({ answer: 'A', state: { answers: ['A'] } })), steps: [says('Which?', call(ask))] }, { approval: manual, decide: every(() => ({ answer: 'User skipped', reason: 'no time', skip: true })), steps: [says('', call(ask))] }, {},
  ] }),
  waiting: () => ({ turns: [
    { approval: manual, steps: [says('May I?', call(remove), call(read))] }, { approval: manual, meanwhile: ({ turn }: Any) => (turn === 2 ? [{ stop: true }] : []), steps: [says('Reading.', call(read))] }, {},
  ] }),
  headless: () => ({ tools: ['files', 'lobe-user-interaction'], turns: [{ steps: [says('', call(remove), call(ask))] }, {}] }),
  pictures: () => ({ turns: [{ pictures: [8], prompt: 'What is this?' }, { pictures: [16, 24], steps: [says('', call(read))] }, {}] }),
  'pictures-inline': () => ({ env: { LLM_VISION_IMAGE_USE_BASE64: '1' }, turns: [{ pictures: [8], prompt: 'What is this?' }, { pictures: [16, 24], steps: [says('', call(read))] }] }),
  retries: () => ({ turns: [
    { steps: [{ refuse: { body: { error: { message: 'overloaded', type: 'overloaded_error' } }, status: 529 } }, { cut: { message: 'overloaded', type: 'overloaded_error' }, text: 'Half an' }, says('', call(read))] }, { steps: [{ text: '' }, { text: 'Now.' }] }, {},
  ] }),
  // Nothing but thinking, shown or not, is not an answer. What was shown stays.
  'output-limit': () => ({ turns: [
    { steps: [says('', call(read)), { full: true, thinking: 'It could be one thing. Or another.' }] }, { steps: [{ full: true, text: '' }] }, { steps: [{ full: true, text: ' ', thinking: 'Hm.' }] },
    { steps: [{ full: true, text: 'The first half', thinking: 'Hm.' }] }, {},
  ] }),
  // The plain case: ten questions, then a prompt that is cut away in the end.
  'unsaved-plain': () => ({ turns: [...Array.from({ length: 10 }, () => ({})), { chatConfig: limited(9), steps: reads(5), unsaved: true }] }),
  // A member of a group answers the instruction of the supervisor.
  'unsaved-member': () => ({ group: true, tools: ['files', 'dice'], turns: [
    ...talked(), { chatConfig: limited(7), member: true, prompt: '<speaker name="Supervisor" />\nLook into it.', steps: reads(5), unsaved: true },
    { steps: reads(1) },
    { chatConfig: limited(7), member: true, prompt: '<speaker name="Supervisor" />\nAnd again.', steps: [...reads(2), says('', call(read), call('dice____roll')), ...reads(3)], unsaved: true }, {},
  ] }),
  // A run that has to hand in evidence.
  'unsaved-evidence': () => ({ turns: [
    ...talked(), { chatConfig: limited(9), prompt: 'Hand in what shows that the goal is met.', steps: reads(6), trigger: 'verify', unsaved: true },
    { chatConfig: limited(4), prompt: 'Hand in what shows that the goal is met.', steps: [says('', call(read), call(read)), ...reads(2)], trigger: 'verify', unsaved: true }, {},
  ] }),
  // An instruction that is not stored: the runtime keeps its messages in memory, until something makes it read the rows.
  unsaved: () => ({ tools: ['files', 'dice'], turns: [...talked(), { chatConfig: limited(9), steps: reads(6), unsaved: true }, {}] }),
  'unsaved-cut': () => ({ turns: [...talked(), { chatConfig: limited(4), steps: reads(6), unsaved: true }, { chatConfig: limited(1), steps: reads(2), unsaved: true }] }),
  'unsaved-whole': () => ({ turns: [...talked(), { steps: [{ thinking: 'First this.', ...says('Now.', call(read)) }, ...reads(3)], unsaved: true }, {}] }),
  'unsaved-parallel': () => ({ tools: ['files', 'dice'], turns: [
    ...talked(), { chatConfig: limited(7), steps: [...reads(2), says('Both.', call(read), call('dice____roll')), ...reads(3)], unsaved: true }, { steps: [says('', call(read), call(write)), ...reads(1)], unsaved: true }, {},
  ] }),
  'unsaved-refused': () => ({ tools: ['files', 'mail', 'lobe-user-interaction'], turns: [
    ...talked(), { chatConfig: limited(8), steps: [
      says('', call('files____readFile____builtin', {})), says('', call(read, '{')), says('', call(ask)), says('', call('nothing', {}), call(read)), says('', call(write), call(remove)),
      ...Array.from({ length: 5 }, (_, i) => says('', call('mail____find____builtin', { query: `${i}` }))),
    ], unsaved: true }, {},
  ] }),
  'unsaved-failing': () => ({ turns: [
    ...talked(), { chatConfig: limited(8), steps: [says('', call(read)), says('', call(write)), ...reads(1)], tools: { read: { content: '', error: { message: 'Not there', type: 'PluginServerError' }, success: false }, write: { content: 'No room', error: { message: 'No room' }, success: false } }, unsaved: true },
    { steps: [says('', call(read)), { cut: { message: 'overloaded', type: 'overloaded_error' }, text: 'Half an' }, ...reads(1)], unsaved: true },
  ] }),
  'unsaved-approve': () => ({ turns: [
    ...talked(), { approval: manual, chatConfig: limited(6), decide: every(() => ({ approve: true })), steps: [...reads(2), says('May I?', call(remove)), ...reads(3)], unsaved: true },
    { approval: manual, decide: every(() => ({ approve: false, reason: 'Keep it' })), steps: [...reads(1), says('May I?', call(remove)), ...reads(1)], unsaved: true }, {},
  ] }),
  'unsaved-steer': () => ({ turns: [...talked(), { chatConfig: limited(6), meanwhile: ({ turn }: Any) => (turn === 5 ? [{ steer: 'Use b.txt' }] : []), steps: reads(5), unsaved: true }, {}] }),
  'unsaved-compression': () => ({ turns: [
    ...talked(), { steps: reads(9), tools: { read: () => ({ content: long(9000) }) }, unsaved: true }, {},
  ], window: 24_000 }),
  'unsaved-compression-start': () => ({ turns: [
    { steps: reads(4), tools: { read: () => ({ content: long(9000) }) } }, { prompt: long(9000), steps: reads(3), unsaved: true }, { steps: [says('', call(read), call(write))], unsaved: true },
  ], window: 24_000 }),
  // The history is too long before the first request, while the row of the answer is still empty.
  'unsaved-compression-first': () => ({ turns: [
    { prompt: long(12_000), steps: reads(1), tools: { read: () => ({ content: long(9000) }) } }, { prompt: long(26_000), steps: reads(3), unsaved: true }, {},
  ], window: 24_000 }),
  'unsaved-tools': () => ({ activatable: later, tools: ['files', 'lobe-activator', 'lobe-agent', ...later], turns: [
    ...talked(), { chatConfig: limited(9), steps: [
      says('', call('lobe-agent____createTodos____builtin', { adds: ['one', 'two'] })), says('', call('lobe-activator____activateTools____builtin', { identifiers: ['calendar'] })), says('', call('calendar____list____builtin', { day: '2026-01-05' })),
      ...reads(12), says('', call('lobe-agent____updateTodos____builtin')),
    ], unsaved: true }, {},
  ] }),
  'unsaved-closing': () => ({ turns: [...talked(), { chatConfig: limited(5), maxSteps: 5, reply: ({ kind }: Any) => (kind === 'closing' ? { text: 'That is all.' } : says('', call(read))), unsaved: true }, {}] }),
  'unsaved-stop': () => ({ turns: [...talked(), { chatConfig: limited(5), meanwhile: ({ turn }: Any) => (turn === 4 ? [{ stop: true }] : []), steps: reads(5), unsaved: true }, {}] }),
  'unsaved-pictures': () => ({ turns: [{ pictures: [8], prompt: 'What is this?', steps: reads(1) }, { chatConfig: limited(4), steps: reads(3), unsaved: true }, { pictures: [12], prompt: 'And this?' }, { chatConfig: limited(6), steps: [...reads(1), says('', call(read), call(read)), ...reads(1)], unsaved: true }, {}] }),
  fails: () => ({ turns: [{ steps: [says('', call(read)), { refuse: { body: { error: { message: 'bad request', type: 'invalid_request_error' } }, status: 400 } }] }, {}] }),
};

/** Everything together, by chance. */
const anything = (): Omit<Talk, 'model' | 'name'> => {
  const tools = ['files', ...Object.keys(manifests).filter((id) => id !== 'files' && chance(0.5))];
  const activatable = tools.includes('lobe-activator') ? tools.filter((id) => later.includes(id)) : [];
  const busy = chance(0.25);
  return {
    activatable, systemRole: chance(0.8) ? undefined : phrase(30), tools: chance(0.05) ? ['files'] : tools,
    turns: Array.from({ length: 1 + int(4) }, (_, index) => {
      const rounds = chance(0.1) ? 12 + int(6) : int(5);
      const approval = chance(0.4) ? manual : undefined;
      const chatConfig: Any = { ...(chance(0.2) && { enableContextCompression: false }), ...(chance(0.3) && { historyCount: 1 + int(6), enableHistoryCount: true }), ...(chance(0.3) && { enableReasoning: true, reasoningBudgetToken: 1024 }), ...(chance(0.2) && { toolResultMaxLength: 2000 }) };
      return {
        approval, chatConfig,
        decide: chance(0.9) ? every(() => (chance(0.6) ? { approve: true } : { approve: false, ...(chance(0.5) && { reason: phrase(3) }) })) : undefined,
        maxSteps: chance(0.15) ? 1 + int(6) : undefined,
        meanwhile: ({ phase, turn }: Any) => {
          const approved = phase === 'human_approved_tool';
          // The step before this one opened an answer and then found the history too long.
          if (phase === 'compression_required') return [];
          // LobeHub never shows a message to the run that follows a decision, unless
          // it came after that. It counts one empty answer more then.
          if (approved ? !chatConfig.enableHistoryCount && chance(0.1) : !approval && chance(0.04)) return Array.from({ length: 1 + int(2) }, () => ({ steer: phrase(6) }));
          // After an answer Go starts its calls, or ends, before it looks for a stop.
          // LobeHub starts an approved call even when the run was just stopped.
          return turn > 0 && !approved && phase !== 'llm_result' && chance(0.02) ? [{ stop: true }] : [];
        },
        // Long enough for a cache of the provider to be gone.
        pause: chance(0.2) ? pick([10, 40, 120]) * 60_000 : undefined,
        params: chance(0.3) ? { max_tokens: 2048, temperature: 0.5 } : undefined,
        pictures: chance(0.1) ? some(2, () => 8 + int(24)) : undefined,
        prompt: chance(0.1) ? long(4000) : phrase(15),
        reply: ({ kind, n, names }: Any) => {
          if (chance(0.02)) return { refuse: { body: { error: { message: 'overloaded', type: 'overloaded_error' } }, status: pick([529, 503, 429]) } };
          if (chance(0.02)) return { cut: { message: 'overloaded', type: 'overloaded_error' }, text: chance(0.5) ? phrase(4) : '' };
          const said = { ...(chance(0.4) && { thinking: phrase(10) }), text: chance(0.8) ? phrase(12) : '' };
          if (kind === 'closing' || n > rounds || names.length === 0) return { ...said, text: said.text || 'Done.' };
          const name = () => (chance(0.03) ? pick(['nothing', 'files____readFile____builtin', 'read']) : pick(names.filter((one: string) => !one.includes('askUser') || !approval)) ?? names[0]);
          return { ...said, tools: Array.from({ length: 1 + (chance(0.3) ? int(4) : 0) }, () => { const called = name(); return chance(0.06) ? call(called, pick(broken)) : call(called); }) };
        },
        unsaved: unsaved && index > 0 && chance(0.5),
        summaries: chance(0.15) ? [{ refuse: { body: { error: { message: 'bad summary', type: 'invalid_request_error' } }, status: 400 }, usage: usage() }] : [],
      };
    }),
    window: busy ? 16_000 + int(20_000) : undefined, zone: pick(['Asia/Tokyo', 'UTC', undefined]),
  };
};

(async () => {
  // The same seed names the same rows and operations, and Redis still knows them.
  await w.forget(`*_${seed}[^0-9]*`);
  db = await w.openDB();
  await db.insert(w.schema.users).values({ id: w.USER });
  await db.insert(w.schema.agents).values([AGENT, MEMBER].map((id) => ({ id, userId: w.USER })));
  await db.insert(w.schema.chatGroups).values({ id: GROUP, title: 'Planners', userId: w.USER });
  const inline = { ANTHROPIC_ENABLE_INLINE_TOOLS: '1' };
  if (Number(count) > 0) {
    for (let i = 0; i < Number(count); i += 1) {
      const kind = pick(Object.keys(models));
      if (!only || kind === only) await converse({ env: { ...(chance(0.8) && inline), ...(chance(0.3) && { LLM_VISION_IMAGE_USE_BASE64: '1' }) }, model: pick(models[kind]), name: `random-${kind}-${seed}-${i}`, ...anything() });
    }
  } else
    for (const [name, make] of Object.entries(scenarios))
      for (const kind of Object.keys(models))
        if (!only || `${name}-${kind}`.startsWith(only)) {
          const talk = make();
          await converse({ ...talk, env: { ...inline, ...talk.env }, model: models[kind][0], name: `${name}-${kind}` });
        }
  process.exit(0);
})().catch((error) => {
  process.stderr.write(`RECORDER ${error.stack}\n`);
  process.exit(1);
});
