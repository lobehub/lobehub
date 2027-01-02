/**
 * Records how LobeHub's TypeScript engine calls a tool on a device: what the
 * device gets, and what the model and the database get back.
 *
 *   tsx --tsconfig ../tsconfig.json scripts/record-device.mts <seed> <rounds> > calls.jsonl.gz
 *
 * The device gateway is the only part that is replaced: `fetch` answers for it.
 */
import { createRequire } from 'node:module';

// The gateway only has to exist. Nothing is sent to it.
process.env.DEVICE_GATEWAY_URL = 'http://device-gateway.test';
process.env.DEVICE_GATEWAY_SERVICE_TOKEN = 'service';
const { chance, int, load, maybe, pass, pick, record, rounds, some } = createRequire(import.meta.url)('./rules/kit.cts');

const server = 'apps/server/src/services';
// What visitors may use is up to the deployment. This is what Cloud says of devices.
const gate = load('packages/business-server/src/agent-share/gate.ts');
const gateModule = Object.values(createRequire(import.meta.url).cache).find((one) => one!.exports === gate)!;
gateModule.exports = {
  ...gate,
  isShareBlockedBuiltinDispatch: ({ canUseDevice, visitorFence }: any, identifier: string) => !canUseDevice || (!!visitorFence && identifier !== 'lobe-local-system'),
};
const { ToolExecutionService } = load(`${server}/toolExecution/index.ts`);
const { BuiltinToolsExecutor } = load(`${server}/toolExecution/builtin.ts`);
const { detectUnboundedSearch, buildUnboundedSearchResult } = load(`${server}/toolExecution/serverRuntimes/unboundedSearch.ts`);
const { buildAgentFileScanRequest } = load(`${server}/toolExecution/serverRuntimes/agentFileDiscovery.ts`);
const { completeDeferredShell } = load(`${server}/agentRuntime/AgentRuntimeService/asyncShellResult.ts`);
const { parkAsyncShell } = load('apps/server/src/modules/AgentRuntime/asyncShellPark.ts');
const { resolveRunAgentFiles } = load('apps/server/src/modules/AgentRuntime/executors/resolveRunProjectSkills.ts');
const { describeGatewayResponseFailure } = load('packages/device-gateway-client/src/deviceTransportError.ts');
const { extractCommandFileTargets } = load('packages/tool-runtime/src/commandFileTargets.ts');
const { checkToolArguments } = load('packages/utils/src/checkToolArguments.ts');
const { LocalSystemManifest: offered, RETIRED_LOCAL_SYSTEM_APIS } = load('packages/builtin-tool-local-system/src/index.ts');
// A run from before an update may still hold the calls that are no longer offered.
const REQUIRED: Record<string, string[]> = { executeCode: ['description', 'code'], globFiles: ['pattern'], moveFiles: ['items'] };
const LocalSystemManifest = { ...offered, api: [...offered.api, ...RETIRED_LOCAL_SYSTEM_APIS.map((name: string) => ({ name, parameters: { required: REQUIRED[name] } }))] };
const { BrowserManifest } = load('packages/builtin-tool-browser/src/index.ts');
const { AuvManifest } = load('packages/builtin-tool-auv/src/index.ts');
const { withRepeatSignalState } = load('packages/types/src/tool/repeatSignal.ts');

const MANIFESTS: any[] = [LocalSystemManifest, BrowserManifest, AuvManifest];
/** A database that only holds the device of the run. */
const databaseOf = (managed: boolean) => ({
  select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ workspaceId: null }] }) }) }),
  query: { devices: { findFirst: async () => ({ identitySource: managed ? 'managed-cloud-device' : 'machine-id' }) } },
});

let sent: any;
let asked: any;
let reply: { body?: unknown; status?: number };
let help: { body?: unknown; status?: number };
globalThis.fetch = (async (target: any, init: any) => {
  const url = String(target);
  const body = init?.body ? JSON.parse(init.body) : {};
  if (url.endsWith('/api/device/tool-call')) {
    // The names of the commands are asked for after a call that got one wrong.
    if (sent && body.toolCall.arguments === '{"argv":["invoke","--help"]}') {
      asked = body.toolCall;
      return new Response(JSON.stringify(help.body), { status: help.status ?? 200 });
    }
    sent = body.toolCall;
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  }
  // Both tools are offered by whichever client is asked for its abilities.
  const systemInfo = { supportedTools: ['lobe-browser', 'lobe-computer-use'] };
  if (url.includes('system-info')) return Response.json({ success: true, systemInfo });
  return Response.json({ devices: [{ channels: [{ channel: 'desktop', connectedAt: 1 }], connectedAt: 1, deviceId: 'd1' }], success: true });
}) as typeof fetch;

const POSIX = ['/work/app', '/work/app/', '/work', '/', '/Users/me', '/home/me/code', '/work/my app'];
const WINDOWS = ['C:\\work\\app', 'C:\\', 'c:/work', 'C:\\Users\\me', '\\\\host\\share\\dir'];
const DIRECTORIES = [...POSIX, ...POSIX, ...WINDOWS, undefined];
const FILES = [
  'a.txt', 'pkg/a.txt', './a.txt', '../other/b.md', '/work/app/a.txt', '/work/app/pkg/b.ts', '/etc/hosts', '~/notes.md', 'src\\main.c', 'C:\\work\\app\\x.c',
  'c:/work/y.c', 'C:rel.txt', '/work//app/./z', '..', '/', '', '  ', 'dir/', '\\\\host\\share\\dir\\f', '$HOME/x', 'a*.txt', '/dev/null', '-', 'file with space', 'ünï/é.txt', '/a.txt', '//x/y',
];
const quote = (text: string) => pick([text, `'${text}'`, `"${text}"`, text.replaceAll(' ', '\\ ')]);
const file = () => quote(pick(FILES));
const ROOTS = ['.', './', '~', '~/', '/', '/Users/me', '/Users', '/home/me/', '$HOME', '${HOME}', '/root', '~bob', 'C:\\Users\\me', 'C:/', '%USERPROFILE%', 'src', '/work/app', '/work/app/', '..', '/Volumes', '-', '~/code', '/Users/me/code', '\\~'];
const root = () => pick([(x: string) => x, (x: string) => x, quote])(pick(ROOTS));

/** Commands put together from the parts the two command readers look at. */
const word = () => pick(['foo', "'a b'", '"x$y"', '-n', '20', '-e', 's/a/b/', '-c', '*.ts', '&&', 'x;', '-', '--', "it's", '"open', 'a\\', '\\', '#', '🙂', 'é', '\u00a0', '=', 'A=1', '1', '+5', '<<<', '$(date)', '`x`', '{}', '\\;', '!']);
const redirect = () => pick([() => `> ${file()}`, () => `>>${file()}`, () => '2>&1', () => `2> ${file()}`, () => `< ${file()}`, () => `<${file()}`, () => `&>${file()}`, () => '>', () => '> /dev/null', () => '>&2'])();
const search = () => pick([
  () => `grep ${pick(['-r', '-R', '-rn', '-n', '--recursive', '-rl', '-rnE', '-d recurse', '--directories=recurse', '-rne', '-nr -A 3', '-rA3', '-ri --include=*.ts', '--exclude-dir=node_modules -r', '--exclude-dir node_modules -rn', '-r --exclude-dir={a,b}', '-rh', '-rf pats', ''])} ${pick(['foo', "'a b'", '-e foo', '--regexp=foo', '', '-- -x'])} ${some(2, root).join(' ')}`,
  () => `${pick(['rgrep', 'egrep -r', 'fgrep -R', '/usr/bin/grep -r', 'ggrep -r'])} foo ${some(2, root).join(' ')}`,
  () => `${pick(['find', 'gfind', '/usr/bin/find'])} ${pick(['', '-L', '-H', '-O3', '-D tree', '-D'])} ${some(2, root).join(' ')} ${pick(['', '-name x', '-maxdepth 1', '-maxdepth 2 -name x', '-maxdepth 3', '-maxdepth', '-maxdepth 0x1', '-maxdepth ""', '\\( -name a \\)', '! -name x', '-type f -exec grep foo {} \\;', '-maxdepth -1'])}`,
  () => `${pick(['rg', 'ag'])} ${pick(['', '-n', '-i', '--files', '-g "*.ts"', '-e foo', '-t ts', '-C 3', '-C', '--context 3', '-A3', '-g', '--glob=!x', '-l', '-uu', '--type-list', '-G ts', '--ignore', '--hidden', '-e', '-f pats', '--regexp', '--max-depth 1', '-tn', '-nC2'])} ${pick(['foo', "'a b'", ''])} ${some(2, root).join(' ')}`,
  () => `${pick(['fd', 'fdfind'])} ${pick(['', '-e ts', '-t f', '-h', '--help', '-V', '-H', '-x echo', '--exec echo', '-X rm', '-C ~', '--base-directory /', '--base-directory=~ ', '--search-path ~', '--search-path=/', '-d 1', '-He', '-C src'])} ${pick(['foo', '', "'.*'", '.'])} ${some(2, root).join(' ')}`,
])();
const read = () => `${pick(['cat', 'head', 'tail', 'less', 'sed', 'nl', 'tee', 'bat', '/bin/cat', 'more'])} ${some(4, () => pick([file, file, word])()).join(' ')}`;
const wrap = (command: string) => pick([
  () => command, () => command, () => command, () => `sudo ${command}`, () => `sudo -u bob ${command}`, () => `FOO=1 ${command}`, () => `time ${command}`, () => `env -i A=1 ${command}`, () => `nohup ${command} &`, () => `(${command})`,
  () => `bash -c '${command.replaceAll("'", '"')}'`, () => `sh -lc "${command.replaceAll('"', "'")}"`, () => `/bin/zsh -c ${command.split(' ')[0]}`, () => `bash -c "sh -c '${command.replaceAll(/["']/g, '')}'"`, () => `$(${command})`, () => `\`${command}\``, () => `caffeinate -i ${command}`, () => `nice -n 5 ${command}`, () => `command ${command}`, () => `bash script.sh ${command}`,
])();
const part = (): string => pick([search, search, read, read, () => `cd ${root()}`, () => `cd ${file()}`, () => `pushd ${file()}`, () => 'cd', () => 'cd -', () => `cd -P ${file()}`, () => 'cd $X', () => `echo ${word()} ${redirect()}`, () => `${read()} ${redirect()}`, () => some(5, word).join(' '), () => `cat <<${pick(['EOF', "'EOF'", '-EOF', '"EOF"', ' EOF', '-  EOF', 'EOF > a.txt'])}\n${pick(['cat x', '\tcat ~/y\n', 'grep -r foo ~', ''])}\n${pick(['EOF', '\tEOF', 'EOF ', ''])}\n${read()}`, () => 'ls -la', () => 'pwd', () => 'git status'])();
const command = () => {
  let text = wrap(part());
  for (let n = pick([0, 0, 1, 1, 2, 3]); n > 0; n--) text += pick([' && ', ' || ', '; ', ' | ', '\n', ' & ', ' |& ', '&&', '|', ' ; ', '\r\n', '\\\n', '\t']) + wrap(part());
  return text;
};

const known = () => ({
  instructionPaths: some(3, () => pick(['/work/app/AGENTS.md', '/work/CLAUDE.md', 'C:\\work\\AGENTS.md', '/AGENTS.md', 'AGENTS.md'])),
  skillNames: some(2, () => pick(['deploy', 'Review', 'écrit'])),
  ...maybe({ disabledSkillIds: () => some(2, () => pick(['project:lint', 'project:deploy', 'other'])) }),
});
const discovered = () => ({
  deviceId: pick(['d1', 'd1', 'd2']),
  dirs: some(2, () => pick(['/work/app/pkg', '/etc', '/work/other'])),
  instructionPaths: some(2, () => pick(['/work/app/pkg/AGENTS.md', '/etc/AGENTS.md'])),
  skills: some(2, () => ({ description: 'd', location: '/x/SKILL.md', name: pick(['lint', 'Pack']) })),
});
/** What a run knows of the files of its device, by the function that says so. */
const runFiles = (input: any) => resolveRunAgentFiles({
  binding: { device: { systemInfo: { workingDirectory: input.device.workingDirectory } } },
  discoveredAgentFiles: input.step.discoveredAgentFiles,
  plan: { skills: { skills: (input.device.skillNames ?? []).map((name: string) => ({ name })) } },
  world: { disabledPluginIds: input.device.disabledSkillIds, projectInstructions: (input.device.instructionPaths ?? []).map((path: string) => ({ path })) },
}, input.device.id);

/** The directories the run knows when a call needs a scan, or null. */
const toScan = (input: any) =>
  buildAgentFileScanRequest({ agentFiles: runFiles(input), apiName: input.api, args: input.args, workingDirectory: input.device.workingDirectory })?.knownDirs ?? null;

const scan = () => pick([
  null, 'x', {}, { dirs: [] }, { dirs: 'x' },
  {
    dirs: ['/work/app/pkg', ...some(1, () => pick([1, '/etc']))], outcome: 'ok', durationMs: 3,
    ...maybe({
      instructions: () => some(3, () => ({ ...maybe({ content: () => pick(['Be kind', '', 7]), path: () => pick(['/work/app/AGENTS.md', '/work/app/pkg/AGENTS.md', '/etc/CLAUDE.md', 1]), source: () => pick(['CLAUDE.md', 2]) }, 0.85) })),
      skills: () => some(4, () => ({ ...maybe({ description: () => pick(['Does it', '  padded ', ' ', 3]), name: () => pick(['lint', 'LINT', 'deploy', 'Pack', 'new', 5]), path: () => pick(['/s/SKILL.md', 1]) }, 0.9), ...maybe({ disableModelInvocation: () => pick([true, false]), scope: () => pick(['device', 'project']) }, 0.2) })),
    }, 0.9),
  },
]);
const shellState = () => ({
  ...maybe({ commandId: () => pick(['sh_1', 'sh_1', 'sh_1', '', 7]) }, 0.8),
  ...maybe({ shell_id: () => 'sh_2', exitCode: () => pick([0, 1, 127, null, '1']), exit_code: () => pick([0, 2]), error: () => pick(['boom', '', null, 'Shell ID sh_1 not found', 'shell id sh_1 belongs to another running app', { a: 1 }]), success: () => chance(0.5), signal: () => pick(['SIGKILL', '']), outputFiles: () => pick([{ stdout: { path: '/tmp/out' } }, { stdout: 'x' }, []]), output_files: () => ({ stdout: { path: '/tmp/out2' } }), stdout: () => 'text' }, 0.15),
  ...maybe({ completionWatch: () => pick([true, true, 'yes', false]), isBackground: () => pick([true, true, false]), running: () => pick([true, true, false, 'x']) }, 0.6),
});
const answer = (api: string) => {
  const state = pick([undefined, null, 'text', 3, [], {}, { a: 1, b: null }, { mcpApp: { resourceUri: 'ui://x' }, content: [] }, ...(api === 'runCommand' ? [shellState(), shellState(), shellState(), shellState(), shellState()] : [])]);
  const scanned = state && typeof state === 'object' && !Array.isArray(state) && chance(0.6) ? { ...state, agentFileScan: scan() } : state;
  return {
    content: pick(['done', 'done', '', 'Shell command timed out', 'fetch failed: ECONNRESET', '403', ...(chance(0.3) ? [null, { a: [1, 'é<>'] }, 5, undefined] : [])]),
    ...(chance(0.35) ? { error: pick(['boom', '', 'timed out after 3s', 'Forbidden', null, { code: 'ENOENT', message: 'no such file' }, { message: 'rate limit' }, { status: 403 }, 7]) } : {}),
    state: scanned,
    success: pick([true, true, true, false, false, ...(chance(0.1) ? [undefined] : [])]),
  };
};

/** What belongs to the host and a model may still fill in. */
const guessed = () => maybe({ env: () => pick([{ A: '1', LOBEHUB_TOPIC_ID: 'mine' }, 'ab', null, []]), sandbox: () => pick([true, false]), sandboxNetwork: () => true, sandboxRoot: () => '/', topicId: () => 'mine', agentId: () => 'x' }, 0.08);
const ARGUMENTS: Record<string, () => any> = {
  editFile: () => ({ file_path: pick(FILES), old_string: 'a', new_string: 'b' }),
  readFile: () => ({ path: pick(FILES), ...maybe({ loc: () => [0, 10] }) }),
  writeFile: () => ({ path: pick(FILES), content: 'x <y> & "z" \u2028 🙂' }),
  runCommand: () => ({
    command: chance(0.9) ? command() : pick([undefined, 5, null]),
    ...maybe({ description: () => pick(['Say hi', '  ', '']), run_in_background: () => pick([true, false, 'true']), timeout: () => 5000 }, 0.4),
    ...guessed(),
  }),
  executeCode: () => ({ code: pick(['print(1)', 'print("é <&>")\n', '']), ...maybe({ description: () => 'Say hi', language: () => pick(['python', 'javascript', 'ruby']), timeout: () => 5000 }, 0.4), ...guessed() }),
  globFiles: () => ({ pattern: '**/*.ts', ...maybe({ scope: () => pick(['.', 'src', null, '', '/etc']) }) }),
};
const argumentsOf = (api: string) => {
  const made = (ARGUMENTS[api] ?? (() => maybe({ path: () => 'a', scope: () => pick(['.', 'src', null, '', '/etc']), shell_id: () => 'sh_1', items: () => [{ oldPath: 'a', newPath: 'b' }] })))();
  if (chance(0.15)) Object.assign(made, maybe({ cwd: () => '/etc', agentFileScan: () => ({ knownDirs: ['/'] }), '2': () => 'two', '1': () => 'one' }));
  const text = JSON.stringify(made);
  if (chance(0.9)) return text;
  return pick(['', '  ', 'null', '0', '5', '"abc"', '"é🙂"', 'true', 'false', '[]', '[1,{"a":2}]', '{}', text.slice(0, int(text.length)), text + '}', '{"a":1,"a":2}', "{'a':1}", '{"a":{"b":1}', '{"a":[1,2', '{"path":"x\\', '\ufeff{}', '{"__proto__":{"a":1}}']);
};

const contextOf = (input: any, more: any) => ({
  activeDeviceId: input.device.id, activeDeviceScope: input.device.scope, agentFiles: runFiles(input), agentId: input.scope.agentId, topicId: input.scope.topicId, workspaceId: input.scope.workspaceId, userId: 'u1',
  agentShareVisitor: input.scope.visitor, executionTimeoutMs: 60_000, localSandbox: input.device.sandbox ?? undefined, localSandboxNetwork: input.device.sandboxNetwork, model: input.step.model, provider: input.step.provider,
  operationId: 'op1', skipResultTruncation: true, toolCallId: 'tc1', toolManifestMap: { ...Object.fromEntries((input.device.knownToolIds ?? []).map((id: string) => [id, {}])), [input.identifier]: input.manifest }, workingDirectory: input.device.workingDirectory, ...more,
});

const call = async (input: any) => {
  sent = asked = undefined;
  reply = input.reply;
  help = input.help ?? {};
  const payload = { apiName: input.api, arguments: input.arguments, id: 'tc1', identifier: input.identifier, type: input.identifier === 'tools' ? 'mcp' : 'builtin' };
  const builtins = new BuiltinToolsExecutor(undefined, 'u1');
  // With a database the whole service would want a whole conversation in it.
  const shared = (input.scope.workspaceId || input.scope.visitor) && input.shared && input.device.id;
  const executor = shared ? { execute: (tool: any, context: any) => builtins.execute(tool, { ...context, serverDB: databaseOf(!!input.managed) }) } : builtins;
  const service = new ToolExecutionService({ builtinToolsExecutor: executor, mcpService: undefined });
  const result = await service.executeTool(payload, contextOf(input, {}));
  const { content, error, repeatSignal, success } = result;
  // The engine puts the signal into the state when it stores the result.
  const state = withRepeatSignalState(result.state, repeatSignal);
  return { result: { content, error, state, success }, ...(asked && { asked: { apiName: asked.apiName, identifier: asked.identifier } }), sent: sent && { apiName: sent.apiName, arguments: JSON.parse(sent.arguments.trim() || 'null'), identifier: sent.identifier } };
};

const visitorOf = () => ({
  agentId: 'a1', canUseDevice: chance(0.75), visitorUserId: 'v1',
  ...(chance(0.6) ? { visitorFence: { deviceId: pick(['d1', 'd1', 'd1', 'd2']), sharedPaths: some(2, () => pick(['/data', '/srv/my files'])) } } : {}),
});
const scopeOf = () => ({ agentId: 'a1', topicId: 't1', ...(chance(0.3) ? { workspaceId: 'w1' } : {}), ...(chance(0.25) ? { visitor: visitorOf() } : {}) });
const deviceOf = () => ({
  ...(chance(0.95) ? { id: 'd1' } : {}), workingDirectory: pick(DIRECTORIES), knownToolIds: pick([[], ['lobe-remote-device']]),
  sandbox: pick([true, false, null]), sandboxNetwork: chance(0.5), ...known(), ...(chance(0.3) ? { scope: 'personal' } : {}),
});
const stepOf = () => ({ ...maybe({ model: () => 'gpt', provider: () => 'openai', discoveredAgentFiles: discovered }, 0.5) });

// Calls from before the tool had its name.
const FormerAuv = { ...AuvManifest, identifier: 'lobe-computer-use' };
const COMMANDS = ['input.type', 'input.typeText', 'screen.', 'app', 'window.list.all', 'é'];
const wrongCommand = () => {
  const unknown = `error: unknown invoke command ${pick(COMMANDS)}; use \`auv invoke --help\``;
  const targeted = `error: ${pick(['Windows', 'Windows', 'Windows', 'windows'])} targeted keyboard input is not supported`;
  const text = pick([unknown, unknown, targeted, targeted, `${unknown}\n${targeted}`, `${targeted}\n${unknown}`]);
  return pick([
    () => ({ content: unknown, error: { message: targeted }, success: false }), () => ({ content: targeted, error: unknown, success: false }),
    () => ({ content: JSON.stringify({ argv: ['invoke', 'x'], exitCode: 2, stderr: text }), error: { message: text }, success: false }),
    () => ({ content: '', error: text, success: false }), () => ({ content: 'exit 2', error: text, success: false }), () => ({ content: null, error: { message: text }, success: false }),
    () => ({ content: text, success: false }), () => ({ content: text, success: true }), () => ({ content: '', error: { message: 'no display' }, success: false }),
  ])();
};
const helpText = () => ['Commands:', '                       macOS    Linux    Windows', ...some(7, () => pick([
  '  display.list         yes      yes      yes      List connected displays.', '  application.activate yes      no       yes      Bring it to the front.', '  input.typeText       yes      partial  Type text.',
  '  input.click          yes', '  overlay.outline      yes', '  scan.run             no', '  Window.Move          yes', '  help                 Print help', '   deep.er             yes', '  auv invoke screen.findText --help', '  window.close', '  input.key\u00A0yes', '  a_b.c1\tyes',
]))].join(pick(['\n', '\n', '\n', '\r\n', '\u2028']));
const helpReply = () => pick([
  () => ({ body: { content: JSON.stringify({ argv: ['invoke', '--help'], exitCode: 0, output: helpText() }), success: true } }), () => ({ body: { content: JSON.stringify({ exitCode: 0, output: helpText() }), success: true } }),
  () => ({ body: { content: helpText(), success: true } }), () => ({ body: { content: JSON.stringify({ output: 5 }), success: true } }), () => ({ body: { content: 'null', success: true } }), () => ({ body: { content: helpText(), error: 'no', success: false } }), () => ({ body: { content: '' } }), () => ({ status: 500, body: {} }),
])();

/** Commands at a point of the screen, and what a device says of them. See `repeatSignal.ts`. */
const POINTER = ['input.click', 'input.clickPoint', 'input.clickPoint', 'input.doubleClickPoint', 'input.drag', 'input.dragPoint', 'input.hoverPoint', 'input.mouseDown', 'input.mouseUp', 'input.movePoint', 'input.scrollPoint'];
const COORDINATES = ['0', '31', '32', '434', '438', '500', '224.5', '-0', '-1', '-33', '-32.5', '1e2', '5.', '.5', '+5', '', ' 64 ', '\ufeff7\n', '0x40', '0X1f', '-0x1', '0b11', '0o17', '0x', '1_000', '1,5', '12px', '٣', 'Infinity', '-Infinity', 'NaN', '1e999', '1e21', '5e-324', '9007199254740993', '--5'];
const FLAGS = ['--x', '--y', '--from-x', '--from-y', '--to-x', '--to-y', '--X', '--button', '--target', '--input-policy', '--', '--é', '--🙂', '--\uffee'];
const coordinate = () => pick(COORDINATES);
const flag = () => pick([() => [pick(FLAGS), coordinate()], () => [pick(FLAGS), coordinate()], () => [`${pick(FLAGS)}=${coordinate()}`], () => [`${pick(FLAGS)}=a=b`], () => [pick(FLAGS), pick(['right', 'a|b', '🙂'])], () => [pick(FLAGS)], () => ['--=5']])();
const pointerArgv = () => [
  ...(chance(0.9) ? ['invoke'] : []), chance(0.9) ? pick(POINTER) : pick(['input.typeText', 'display.captureRegion', 'window.list', 'INPUT.click', '', 'invoke']),
  ...some(3, coordinate), ...some(4, flag).flat(), ...some(1, coordinate), ...(chance(0.04) ? [pick(['--help', '-h'])] : []), ...(chance(0.1) ? [pick([5, null, ['1'], { a: 1 }])] : []),
];
const VOLATILE = ['duration_ms', 'elapsed_ms', 'finished_at', 'from_point', 'point', 'requested_point', 'run_id', 'screen_point', 'stack_index', 'started_at', 'store_root', 'timestamp', 'to_point'];
// No emoji: Go puts them after the letters, which only changes the order within a key that Go compares with its own.
const KEYS = ['ok', 'selected_path', 'selectedPath', 'Ok', 'argv', 'é', 'e', 'E', 'f', '_', '-', 'a-b', 'a_b', 'ab', 'a b', '10', '9', '01', 'ß', 'ss', 'Point', '点', ''];
const said = (depth = 0): any => pick([
  () => coordinate(), () => pick([0, 1, -0.5, 1e21, 1e-7, true, false, null]), () => some(3, () => said(depth + 1)),
  ...(depth < 3 ? [() => Object.fromEntries(some(7, () => [chance(0.4) ? pick(VOLATILE) : pick(KEYS), said(depth + 1)]))] : []),
])();
const pointerAnswer = (argv: unknown) => ({
  content: pick([
    () => JSON.stringify({ argv, ok: true, result: { requested_point: { x: int(999), y: 224 }, selected_path: pick(['foreground', 'background']), stack_index: int(99), argv: ['kept'] }, run_id: `run_${int(999)}`, store_root: '/tmp/auv' }),
    () => JSON.stringify(said()), () => JSON.stringify(said()), () => JSON.stringify({ ...said(), argv, output: 'é <&>\u2028"' }), () => pick(['not json', '', '  ', 'null', '5', '"x"', '[]', '{}', ' {"b":1,"a":2} ', '{"a":1,"a":2}', '{"a":1', '{"__proto__":{"b":1}}', '{"a":"\\ud83d"}', '{"n":1.0,"z":-0,"big":12345678901234567890}']),
    () => pick([null, undefined, { b: 1, a: [{ run_id: 1 }] }, 5]),
  ])(),
  ...(chance(0.1) ? { error: 'boom' } : {}),
  ...(chance(0.7) ? { state: pick([undefined, null, 'text', 3, [], [1], {}, { a: 1, b: null }, { _repeatSignal: 'old', z: 1 }]) } : {}),
  success: pick([true, true, true, true, true, true, false, undefined]),
});
/** The inputs of `repeatSignal.test.ts`. */
const POINTED = [
  ['invoke', 'input.clickPoint', '434', '224'], ['invoke', 'input.clickPoint', '438', '224'], ['invoke', 'input.clickPoint', '500', '224'],
  ['invoke', 'input.clickPoint', '--button', 'right', '--x', '434', '--y=224'], ['invoke', 'input.clickPoint', '--y', '230', '--x=440', '--button=right'],
  ['invoke', 'input.clickPoint', '--button', 'right', '--x', '434', '--y', '224', '--input-policy', 'background-only'],
  ['invoke', 'display.captureRegion', '0', '0', '800', '600'], ['invoke', 'window.list'], ['invoke', 'input.clickPoint', '--help'], [], undefined, 'invoke input.clickPoint 1 2', { 0: 'invoke' },
];

const mcp = { api: [{ name: 'run', parameters: { required: ['x'], type: 'object' } }], identifier: 'tools', mcpParams: { args: [], command: 'server', name: 'tools', type: 'stdio' } };

(async () => {
  for (let i = 0; i < rounds * 100; i++) {
    const manifest = pick([LocalSystemManifest, LocalSystemManifest, LocalSystemManifest, LocalSystemManifest, BrowserManifest, AuvManifest, FormerAuv, mcp]);
    const api = chance(0.03) ? 'nothing' : manifest === LocalSystemManifest && chance(0.45) ? 'runCommand' : pick(manifest.api as any[]).name;
    const scope = scopeOf();
    const device = deviceOf();
    // Without a device MCP calls look for another one, which the host does.
    if (manifest === mcp) device.id = 'd1';
    const input = {
      api, arguments: argumentsOf(api), device, identifier: manifest.identifier, manifest: { api: manifest.api.map(({ name, parameters }: any) => ({ name, parameters: { required: parameters?.required } })), ...(manifest === mcp ? { mcpParams: mcp.mcpParams } : {}) },
      reply: chance(0.06) && manifest !== mcp ? { status: 503, body: { content: '桌面设备不在线', error: 'DEVICE_OFFLINE', success: false } } : { body: answer(api) },
      scope: manifest === mcp && scope.workspaceId ? { agentId: 'a1', topicId: 't1' } : scope, shared: chance(0.8), step: stepOf(),
    };
    if (api === 'runCommand' && (manifest === AuvManifest || manifest === FormerAuv) && !input.reply.status) {
      Object.assign(input, { help: helpReply() });
      if (chance(0.7)) input.reply = { body: wrongCommand() };
    }
    if ('visitor' in input.scope) {
      Object.assign(input, { managed: chance(0.5) });
      // A client from before the fence.
      if (chance(0.1)) input.reply = { body: { content: '', error: 'Unknown tool API: runVisitorFencedTool', success: false } };
    }
    // The type of an MCP error is text, as is one from behind the fence. Another one makes the old engine throw.
    if ((manifest === mcp || (scope as any).visitor?.visitorFence) && typeof (input.reply.body as any).error !== 'string') delete (input.reply.body as any).error;
    // The state of an MCP call is its result.
    if (manifest === mcp && typeof (input.reply.body as any).state !== 'object') delete (input.reply.body as any).state;
    // With a database an offline device is waited for.
    if (input.reply.status) input.shared = false;
    await record('call', input, call);

    const directory = pick(DIRECTORIES);
    await record('search', { command: command(), directory }, (one: any) => {
      const found = detectUnboundedSearch(one.command, { workingDirectory: one.directory });
      return found ? buildUnboundedSearchResult(found, { workingDirectory: one.directory }) : null;
    });
    await record('targets', { command: command() }, (one: any) => extractCommandFileTargets(one.command));
    const target = pick(['editFile', 'readFile', 'writeFile', 'runCommand']);
    await record('scan', { api: target, args: ARGUMENTS[target](), device: { ...known(), id: 'd1', workingDirectory: directory }, step: { discoveredAgentFiles: discovered() } }, toScan);
    await record('arguments', { text: argumentsOf(target) }, (one: any) => {
      const wrong = checkToolArguments(one.text);
      return wrong ? { content: wrong.content, error: { code: wrong.code, message: wrong.message }, success: false } : null;
    });

    // A command that outlives its call: the card while it runs, and its result.
    const shell = { ...shellState(), ...(chance(0.8) ? { commandId: 'sh_1', completionWatch: true, running: true } : {}) };
    const late = { ...answer('runCommand'), ...maybe({ executionTimeMs: () => 1234 }), content: pick(['done', '', '  ', null, undefined]), state: pick([undefined, shellState(), { exitCode: 0 }, { exitCode: 3, stdout: 'x' }]) };
    await record('shell', {
      device: { ...maybe({ enabledToolIds: () => pick([['lobe-agent-documents'], ['x']]), resultMaxLength: () => 500 }) }, scope: scopeOf(), ended: chance(0.85) ? late : null, later: pick([0, 0, 900, 61_000]), waited: pick([undefined, 0, 850]),
      state: { ...shell, ...maybe({ backgroundTask: () => ({ description: 'x', host: { kind: 'device' }, startedAt: 1, status: pick(['running', 'running', 'stopped']), taskId: 'sh_1' }) }) },
    }, async (one: any) => {
      let card: any;
      let ended: any;
      const { agentId, topicId, workspaceId } = one.scope;
      const parked = await parkAsyncShell(
        { messageModel: { create: async (row: any) => ((card = row.pluginState), { id: 'row' }) }, operationId: 'op1', streamManager: {}, topicId } as any,
        { parentMessageId: 'm', resultLimit: { canReadArchive: (one.device.enabledToolIds ?? []).includes('lobe-agent-documents'), maxLength: one.device.resultMaxLength }, state: { origin: { agentId, workspaceId } } as any, toolCall: { apiName: 'runCommand', id: 'tc1', identifier: 'lobe-local-system' } as any },
        { executionTime: one.waited, state: one.state },
      );
      if (!parked) return null;
      card = JSON.parse(JSON.stringify(card));
      const error = one.ended?.error;
      // The route gives the error this form before it hands the result over.
      const payload = error === undefined || error === null ? undefined : typeof error === 'string' ? { message: error, type: 'device_error' } : typeof error.message === 'string' ? error : { message: String(error), type: 'device_error' };
      pass(one.later);
      await completeDeferredShell({
        controlCompletedToolResult: async ({ result }: any) => ((ended = result), { blocked: false, cancelled: false, result }),
        findParkedToolMessageId: async () => 'row',
        messageModel: { findMessagePlugin: async () => ({ id: 'row', state: card }), updateToolMessage: async () => ({ applied: true, success: true }) } as any,
        tryResumeParentFromAsyncTool: async () => true,
      } as any, {
        operationId: 'op1', reason: one.ended ? 'device_result' : 'timeout',
        result: one.ended ? { content: one.ended.content ?? null, error: payload, executionTimeMs: one.ended.executionTimeMs, state: one.ended.state, success: one.ended.success, toolCallId: 'tc1' } : { content: null, success: false, toolCallId: 'tc1' },
      });
      pass(-one.later);
      return { card, ended };
    });
  }
  // Last, so that the calls above stay as they are.
  const point = (argv: unknown, body: unknown) => {
    const { identifier } = pick([AuvManifest, FormerAuv]);
    return record('call', {
      api: 'runCommand', arguments: JSON.stringify({ argv, ...maybe({ reasoning: () => 'Press it' }, 0.3) }), device: { id: 'd1' }, help: { body: {} }, identifier,
      manifest: { api: [{ name: 'runCommand', parameters: {} }] }, reply: { body }, scope: { agentId: 'a1', topicId: 't1' }, shared: false, step: {},
    }, call);
  };
  for (const argv of POINTED)
    for (const success of [true, false]) await point(argv, { content: JSON.stringify({ argv, ok: success, run_id: 'run_a' }), success });
  for (let i = 0; i < rounds * 40; i++) {
    const argv = pointerArgv();
    await point(argv, pointerAnswer(argv));
  }
  // A backslash separates names on Windows only: elsewhere it is one of the file's own letters.
  for (const workingDirectory of ['/work/app', 'C:\\work\\app'])
    for (const path of ['\\', 'pkg\\', '\\\\', '..\\', 'pkg/\\', '/work/app/\\/', '/\\'])
      for (const [api, args] of [['readFile', { path }], ['runCommand', { command: `tail '${path}'` }], ['runCommand', { command: `cd '${path}'` }]] as const)
        await record('scan', { api, args, device: { id: 'd1', workingDirectory }, step: {} }, toScan);
  await record('scan', { api: 'runCommand', args: { command: 'tail \\\\\nls' }, device: { id: 'd1', workingDirectory: '/work/app' }, step: {} }, toScan);
  for (const status of [400, 404, 413, 503, 504])
    for (const body of ['', ' DEVICE_NOT_FOUND ', JSON.stringify({ content: '工具调用超时（60s）', error: 'TIMEOUT', success: false })])
      await record('refusal', { body, status }, (one: any) => {
        const { content, error } = describeGatewayResponseFailure(one.status, one.body, 'tool call');
        return { content, error, success: false };
      });
  process.exit(0);
})();
