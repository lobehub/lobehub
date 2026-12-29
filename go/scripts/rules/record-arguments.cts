/** Repairs, rejects, reads and orders the arguments of tool calls. */
const { FALSY, chance, int, load, loadInternals, maybe, pick, record, rounds, some } = require('./kit.cts');

const { parseToolArgs, planBatchLanes } = loadInternals('packages/agent-runtime/src/executors/tool.ts', ['parseToolArgs', 'planBatchLanes']);
const { sanitizeToolCallArguments } = load('packages/agent-runtime/src/utils/sanitizeToolCallArguments.ts');
const { buildEmptyArgsToolContent, partitionEmptyArgumentsCalls } = load('packages/agent-runtime/src/utils/emptyArgumentsCalls.ts');
const { selectEffectiveToolManifestMap } = load('packages/agent-runtime/src/utils/operationToolSet.ts');

const TEXTS = [
  '', ' ', '{}', ' { } ', '{"a":1}', '{"a":1', '{"a":"x', '{"a":"x\\', '{"a":"x\\n', '{"a":[1,2', '[1,2', '[]', 'null', '"text"', '12', 'true', 'nul', '{"a":tru', '{"a":-', '{"a":1e', '{"b":1,"a":2,"1":3',
  '{"a":NaN}', '{"a":Infinity', '{"a" 1}', '{a:1}', 'oops', '{"a":1}}', '{"a":1} x', '{"path":"C:\\x"}', '{"a":"\\ud83d', '{"a":"\u0001"}', '\ufeff{"a":1}', "{'a':1}", '{"a":{"b":{"c":"d', '{"a":1,}', '{"a":,', '{"a"', '{"', '{', '```json\n{"a":1}\n```', '{"filePath":" /a "}',
];
const PATHS = ['/a', ' /a ', '/b', '', ' ', '中', '\u00a0/a\u00a0'];
const whole = () => JSON.stringify(Object.fromEntries(some(4, () => [pick(['path', 'filePath', 'content', '2', '1', 'é']), pick([...PATHS, 1, null, true, ['x', { y: 1 }], { z: 'deep "quoted" \\ text\n' }])])));
const args = () => {
  const text = whole();
  if (chance(0.2)) return pick(TEXTS);
  return chance(0.5) ? text : text.slice(0, int(text.length + 1));
};
const IDENTIFIERS = ['files', 'todo', 'lobe-agent', 'missing', 'constructor'];
const APIS = ['read', 'write', 'list', 'createTodos', 'updateTodos', 'clearTodos', ''];
const call = () => ({ id: pick(['c1', 'c2', 'c3', "$&$'", '$$']), identifier: pick(IDENTIFIERS), apiName: pick(APIS), ...maybe({ arguments: args, type: () => 'builtin' }, 0.9) });
const KEYWORDS: Record<string, () => unknown> = {
  type: () => pick(['object', 'object', 'object', 'array', null]),
  properties: () => ({ a: { type: 'string' } }),
  required: () => pick([[], [], ['a'], null]),
  additionalProperties: () => false, patternProperties: () => ({}), propertyNames: () => ({}), $schema: () => 's', $id: () => 'i', $defs: () => ({}), definitions: () => ({}), title: () => 't', description: () => 'd', default: () => ({}), examples: () => [],
};
const parameters = () => pick([
  () => maybe(KEYWORDS, 0.3), () => maybe(KEYWORDS, 0.3), () => ({ type: 'object', properties: {} }), () => ({ type: 'object', required: ['a'] }),
  () => ({ type: 'object', [pick(['oneOf', 'anyOf', 'allOf', 'not', 'enum', 'minProperties', 'if', 'x-extra'])]: [] }), () => null, () => 'object', () => [],
])();
const api = () => ({ name: pick(APIS), ...maybe({ parameters }, 0.7), ...maybe({ ordered: () => pick([true, true, false, 'true']), serializeBy: () => pick(['path', 'filePath', '']) }, 0.4) });
const manifest = () => ({ ...maybe({ api: () => some(5, api) }, 0.95), ...maybe({ parameters }, 0.2) });
const manifests = () => Object.fromEntries(IDENTIFIERS.slice(0, 3).filter(() => chance(0.85)).map((id) => [id, manifest()]));

(async () => {
  for (const text of [...TEXTS, 1, null]) await record('sanitize', { arguments: text }, (input: any) => sanitizeToolCallArguments(input.arguments));
  await record('sanitize', {}, (input: any) => sanitizeToolCallArguments(input.arguments));
  for (const value of [...TEXTS, null, { b: 1, a: 2 }, 5]) await record('parse', { arguments: value }, (input: any) => parseToolArgs(input));
  await record('parse', {}, (input: any) => parseToolArgs(input));
  for (const [key, make] of Object.entries(KEYWORDS))
    await record('partitionEmpty', { calls: [{ id: 'a', identifier: 'files', apiName: 'read' }], state: { operationToolSet: { manifestMap: { files: { api: [{ name: 'read', parameters: { [key]: make() } }] } } } } }, (input: any) => partitionEmptyArgumentsCalls(input.calls, input.state));
  const lane = (id: string, path: string, apiName = 'write') => ({ id, identifier: 'files', apiName, arguments: JSON.stringify({ path }) });
  await record('lanes', { calls: [lane('c1', '/a'), lane('c2', '/a'), lane('c3', '/b'), lane('c4', '', 'read'), lane('c5', '', 'read'), lane('c6', '/b')], state: { operationToolSet: { manifestMap: { files: { api: [{ name: 'write', serializeBy: 'path' }, { name: 'read', serializeBy: 'path' }] } } } } }, (input: any) => planBatchLanes(input.state, input.calls));
  for (const manifest of FALSY) await record('manifests', { operationToolSet: { manifestMap: { files: { m: 1 } } }, activatedStepTools: [{ id: 'files', manifest }] }, selectEffectiveToolManifestMap);
  for (let i = 0; i < rounds * 3; i++) {
    await record('sanitize', { arguments: args() }, (input: any) => sanitizeToolCallArguments(input.arguments));
    if (i % 3 === 0) await record('emptyText', call(), buildEmptyArgsToolContent);
    const state = { operationToolSet: { manifestMap: manifests() } };
    const calls = some(6, call).map((c: any) => (chance(0.5) ? { ...c, arguments: pick([undefined, '', ' \n', '\u00a0', null]) } : c));
    await record('partitionEmpty', { calls, state }, (input: any) => partitionEmptyArgumentsCalls(input.calls, input.state));
    await record('lanes', { calls: some(6, () => ({ ...call(), arguments: chance(0.7) ? JSON.stringify({ path: pick(PATHS), filePath: pick(PATHS) }) : args() })), state: { operationToolSet: { manifestMap: manifests() } } }, (input: any) => planBatchLanes(input.state, input.calls));
    const small = () => ({ m: int(9) });
    const map = () => Object.fromEntries(some(3, () => [pick(['files', 'todo', '7', 'x']), small()]));
    await record('manifests', { ...maybe({ operationToolSet: () => maybe({ manifestMap: map, deferredManifestMap: map, enabledToolIds: () => ['files'] }), toolManifestMap: map }, 0.8), ...maybe({ activatedStepTools: () => some(3, () => ({ id: pick(['files', 'x', 'new', '3']), ...maybe({ manifest: small }) })) }) }, selectEffectiveToolManifestMap);
  }
  process.exit(0);
})();
