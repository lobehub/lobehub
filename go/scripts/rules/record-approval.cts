/** Regular expressions, approval rules, audits and the decision on each call. */
const { FALSY, chance, int, load, maybe, pick, record, rounds, some } = require('./kit.cts');

const { GeneralChatAgent } = load('packages/agent-runtime/src/agents/GeneralChatAgent.ts');
const { DEFAULT_SECURITY_BLACKLIST } = load('packages/agent-runtime/src/audit/defaultSecurityBlacklist.ts');
const { InterventionChecker } = load('packages/agent-runtime/src/core/InterventionChecker.ts');
const { dynamicInterventionAudits } = load('packages/builtin-tools/src/dynamicInterventionAudits.ts');
const { APPROVAL_FREE_TOOL_IDS } = load('packages/builtin-tool-activator/src/index.ts');
const { createAgentEmailOutboundAudit } = load('packages/builtin-tool-agent-email/src/index.ts');
const { createDryRunAudit } = load('packages/builtin-tool-dashboard/src/index.ts');
const { renamedBuiltinTools } = load('packages/types/src/index.ts');
const { normalizePathForScope } = load('packages/tool-runtime/src/pathScope.ts');

const PIECES = [
  'a', 'b', 'B', 'é', '.', '\\d', '\\D', '\\w', '\\W', '\\s', '\\S', '\\b', '\\B', '^', '$', '|', '*', '+', '?', '*?', '+?', '??', '{2}', '{1,}', '{0,2}', '{2,1}', '{', '}', ']', '{,2}', '{1',
  '(', ')', '(?:', '(?=', '(?!', '(?<=', '(?<!', '(?<n>', '(?<1>', '(?', '[ab]', '[^a]', '[a-c]', '[c-a]', '[\\d-x]', '[a-\\d]', '[\\w-]', '[-a]', '[^\\s]', '[]', '[^]', '[', '\\', '\\x41', '\\x4', '\\u0041', '\\u4', '\\cA', '\\c', '\\0', '\\07', '\\101', '\\400', '\\8', '\\k',
  '\\-', '\\.', '\\/', '\\p', '😀', '-', ',', '[\\b]', '[\\cA\\c1]', '[\\c]', '[a\\-z]', '\\t', '\\n', '\\r', '\\v', '\\f', '1', ' ', '~',
];
const pattern = (depth: number): string =>
  some(4, () => {
    if (chance(0.3) && depth > 0) return `${pick(['(', '(?:', '(?=', '(?!', '(?<=', '(?<!', '(?<g>'])}${pattern(depth - 1)})${pick(['', '', '', '?', '*', '+', '{0,2}', '{2}'])}`;
    if (chance(0.1) && depth > 0) return `${pattern(0)}|${pattern(0)}`;
    return pick(PIECES.filter((piece) => !/^\(|^\)$|^\[$|^\\$/.test(piece)));
  }).join('');
const SUBJECT = ['a', 'b', 'A', 'B', 'c', 'x', 'é', '1', '8', '0', ' ', '\n', '\r', '\t', '\v', '\f', '\u2028', '\u00a0', '\ufeff', '-', '😀', '\\', 'k', '\u0001', '\u0000', '\b', '{', '}', ',', '2', '.', '~', '/', ']', ' '];
const subject = () => some(8, () => pick(SUBJECT)).join('');
// Left out: back-references, which the port refuses, and repeated group names.
const isLeftOut = (source: string) => /(?<!\\)(?:\\\\)*\\[1-9k]/.test(source) || /\(\?<(\w)>.*\(\?<\1>/.test(source);
const regexp = (source: string, value: string) => record('regexp', { pattern: source, value }, (input: any) => new RegExp(input.pattern).test(input.value));

const COMMANDS = [
  'rm -rf /', 'rm -rf ~', 'rm -rf ./', 'rm -rf /Users/me/', 'rm -r $HOME', 'rm -rf node_modules', 'rm -rf a\nb/', 'cat /etc/passwd', 'vi /etc/sudoers', ':(){ :|:& };:', 'dd if=/dev/zero of=/dev/sda', 'dd of=/dev/disk1', 'mkfs.ext4 /dev/sda1', 'parted x', 'ufw  disable', 'iptables -F', 'systemctl stop firewalld',
  'cat /etc/ssh/sshd_config', 'apt remove systemd', 'yum purge vim', 'echo 1 >/proc/sys/x', 'cat /dev/mem', 'chown -R me /etc', 'chown -R me ./x', 'chmod 4755 /bin/sh', 'chmod u+s python', 'cat .env', 'code a.envrc', 'head prod.env.local', 'cat a.ts | grep process.env', 'python3 -c "post(u, headers={\'a\': os.environ[\'T\']})"', 'cat ~/.ssh/id_rsa', 'cat ~/.ssh/id_rsa.pub', 'cat id_rsa.pub id_rsa', 'cat id_ed25519.pub',
  'cat ~/.aws/credentials', 'less /x/.docker/config.json', 'tail ~/.kube/config', 'cat ~/.git-credentials', 'cat ~/.npmrc', 'cat ~/.zsh_history', 'cat "Login Data"', 'cat ~/.config/gcloud/a.json', 'git status', 'git add', 'git add:x', 'git add .', 'ls -la', 'lh topic list', 'a/lh x', '~lh', '', 'npm\u2028run',
];
const FILES = ['/w/a', '/w', '/w/', 'a', './a', '../a', '../../w/a', '/tmp/x', '/w2/a', '~', '~/a', '~\\a', ' ~/a', 'C:\\w\\a', 'c:/w/a', 'C:a', '\\\\host\\a', '\\a', '/w/../x', '/w/./b//c', ' /w/a ', '/a/.env', '/h/.ssh/id_rsa', '/h/.aws/credentials', '/h/.docker/config.json', '/h/.kube/config', '/h/.git-credentials', '/h/.npmrc', '/h/.bash_history', '/h/.config/gcloud/x.json', '.', '..', ''];
const value = () => pick([() => pick(COMMANDS), () => pick(FILES), () => pick([1, 0, -1.5, 1e21, true, null, [], ['a', null, ['b', 1]], { a: 1 }, 'a:b', 'x'])])();
const args = () => ({ ...maybe({ command: () => pick(COMMANDS), path: () => pick(FILES) }, 0.6), ...maybe({ file_path: () => pick(FILES), directory: () => pick(FILES), oldPath: () => pick(FILES), newPath: () => pick(FILES), pattern: () => pick(['/x/*', '*.ts', '/w/*']), scope: () => pick([...FILES, 3]), items: () => some(3, () => pick([() => maybe({ oldPath: () => pick(FILES), newPath: () => pick([...FILES, 5]) }), () => 'text', () => null])()), url: value }, 0.12) });
const RAW = ['', '{', 'null', '[1]', '"text"', '5', 'true', ' '];
const WILDCARDS = ['git add:*', 'git *', '*', 'git', 'a:*:b', 'a:b', ':*', 'ls -la', '*status', 'rm (x|y)', 'a.b', '*env*', '[a]', '$HOME', '\\a', '^', ''];
const REGEXPS = ['^git\\b', '(?<![\\w./~-])lh(?![\\w./-])', '.*', '^(?!git).*$', '\\.env$', '(', 'a{2', '\\/w\\/'];
const matcher = () => pick([() => pick(WILDCARDS), () => ({ pattern: pick([...COMMANDS, 'git', '/w']), type: pick(['exact', 'prefix']) }), () => ({ pattern: pick(WILDCARDS), type: 'wildcard' }), () => ({ pattern: pick(REGEXPS), type: 'regex' }), () => ({ pattern: 'x', type: 'other' })])();
const match = () => Object.fromEntries(some(2, () => [pick(['command', 'path', 'url', 'missing']), matcher()]));
const rule = () => ({ ...maybe({ match }, 0.85), ...maybe({ policy: () => pick(['never', 'required', 'always']) }, 0.95) });
const AUDITS = Object.keys(dynamicInterventionAudits);
const config = () => pick([
  () => undefined, () => 'never', () => 'required', () => 'always', () => 'require', () => '', () => null, () => some(4, rule), () => some(4, rule),
  () => ({ dynamic: { type: pick(AUDITS), ...maybe({ policy: () => pick(['required', 'always', 'never']), default: () => pick(['never', 'required', 'always']) }) } }), () => ({ dynamic: { type: pick(AUDITS) } }), () => undefined, () => undefined,
])();
const blacklist = () => some(4, () => ({ description: 'd', ...maybe({ match }, 0.95), ...maybe({ policy: () => pick(['required', 'always', 'never']) }, 0.5) }));
const user = () => ({ ...maybe({ approvalMode: () => pick(['manual', 'auto-run', 'allow-list', 'headless']) }, 0.97), ...maybe({ allowList: () => some(2, () => pick(['shell/run', 'shell/other', 'shell'])) }, 0.4), ...maybe({ unattended: () => chance(0.7) }, 0.15) });
const widget = () => ({ workspaceId: pick([null, 'ws', undefined]), manifest: pick([null, undefined, maybe({ env: () => some(2, () => maybe({ connector: () => pick(['github', ' github ', 'slack', ' ', '']), name: () => 'N' }, 0.8)), network: () => maybe({ allow: () => some(2, () => pick(['API.github.com ', 'api.github.com', 'x.io', ' '])) }, 0.9) })]) });
const grant = () => ({ ...maybe({ workspaceId: () => pick([null, 'ws']) }), connectors: some(2, () => pick(['github', 'slack'])), hosts: some(3, () => pick(['api.github.com', 'x.io'])) });
const specific = () => pick([
  () => ({ identifiers: some(2, () => pick(['files', 'files____read', 'web', 5, ''])) }), () => maybe({ threadKey: () => pick(['t', ' ', '', 4, null]) }), () => maybe({ regenerableOnly: () => pick([true, false, 'true', 1]) }), () => maybe({ widgetId: () => pick(['w1', 'w1', 'w2', 3]), versionId: () => pick(['v1', 'v1', 4]) }, 0.95),
])();

/** What GeneralChatAgent decides about one call, and the server does with it. */
const approve = async ({ call, enabledToolIds, holdEmail, manifests, securityBlacklist, userConfig, widget, grants, workingDirectory }: any) => {
  const agent: any = new GeneralChatAgent({
    dynamicInterventionAudits: {
      ...dynamicInterventionAudits,
      agentEmailOutboundAudit: createAgentEmailOutboundAudit({ holdEverySend: () => holdEmail === true }),
      dashboardDryRunAudit: createDryRunAudit({ loadGrants: () => grants, loadVersion: async (w: string, v: string) => (w === 'w1' && v === 'v1' ? widget : undefined) }),
    },
  });
  const state = { operationToolSet: { enabledToolIds, manifestMap: manifests }, plan: { workingDirectory }, securityBlacklist, userInterventionConfig: userConfig };
  const [needed] = await agent.checkInterventionNeeded([call], state);
  return needed.length === 0 ? 'run' : userConfig.approvalMode === 'headless' || userConfig.unattended ? 'reject' : 'ask';
};
const base = (call: any, humanIntervention: unknown, userConfig: any) => ({ call: { identifier: 'shell', apiName: 'run', ...call }, manifests: { shell: { api: [{ name: 'run', humanIntervention }] } }, userConfig });

(async () => {
  await record('blacklist', {}, () => DEFAULT_SECURITY_BLACKLIST);
  for (const source of [...REGEXPS, ...DEFAULT_SECURITY_BLACKLIST.flatMap((item: any) => Object.values(item.match).map((m: any) => m.pattern))])
    for (const command of chance(1) ? COMMANDS.filter((_, i) => (i + source.length) % 6 === 0) : []) await regexp(source, command);
  for (const { description, match } of DEFAULT_SECURITY_BLACKLIST) if (description === 'securityBlacklist.envFiles')
    for (const text of [...COMMANDS, ...FILES].filter((item) => item.includes('.env'))) await regexp((Object.values(match) as any)[0].pattern, text);
  for (const piece of PIECES) for (const text of [subject(), subject()]) if (!isLeftOut(piece)) await regexp(piece, text);
  // Each assertion with each quantifier, and the corners of escapes, names and counts.
  for (const assertion of ['^', '$', '\\b', '\\B', '(?=a)', '(?!a)', '(?<=a)', '(?<!a)']) for (const quantifier of ['*', '+?', '{2}', '{0,1}', '']) for (const text of ['ab', 'cb', 'b', '']) await regexp(`${assertion}${quantifier}b`, text);
  const units = ['\0', '\u001a', '\u0007', '\u00078', '\u0038', '\u0001', '\b', '\u0011', '\u0010', '\u0019', '\u003f', '\u00ff', '1', '8', 'c', 'k', '\\', 'aaaaaaaaaa', 'aaaaaaaaaaa', '\u00018', '\u00011', '?7', '\u00098', ' 0'];
  for (const source of ['\\xé1', '\\u00é1', '\\x', '\\8', '\\9', '\\18', '\\118', '\\377', '\\477', '\\400', '[\\c1]', '[\\c0]', '[\\c9]', '[\\cz]', '[\\c_]', '[\\b]', '\\c1', '\\cA', '\\cZ', '\\ca', '\\cz', '\\7', '\\07', '\\70', '\\78', '\\k', '[\\k]', '[(]\\1', '(?:a)\\1', '(?=a)\\1', '(?<=a)\\1', '(?<!a)\\1', '\\(\\1', '^\\0011$', '^\\0777$', '^a{10}$', '^a{10,11}$', '(?<a1>a)', '(?<1a>a)', '(?<0a>a)', '(?<9a>a)', '(?<a9>a)', '(?<>a)', '(?<a', '(?<$_>a)', '^\\D$', '^\\W$', '^\\S$', '^[^b]$', '[\\d-x]', '[a-', '[a-\\'])
    for (const text of units) await regexp(source, text);
  for (const source of ['^(?=a)', '^(?!a)', 'b(?=c)', '^(?=.*c)', '^\\1111$', '^\\777$', '^b?a', '^a?b$', '^b{0,2}a', '^a{0}b$', '^a{0,0}b$', '^\\xé1$', '^\\u00é1$', '^\\xg1$', '^\\u00g1$', '^\\x411$', '^a{1,0}$', '^[a-a]b?$', '^[a](b)?\\2$']) for (const text of ['ba', 'bac', 'ab', 'bba', 'aab', 'b', 'xé1', 'u00é1', '\0é1', 'xg1', 'u00g1', '\0g1', 'A1', 'a\u0002', 'ab\u0002', 'a', 'I1', '?7']) await regexp(source, text);
  for (let unit = 0; unit < 0x3100; unit += 1 + int(600)) for (const source of ['\\s', '\\w', '.', '\\b']) await regexp(source, String.fromCharCode(unit));
  for (let unit = 0; unit < 0x80; unit++) for (const source of ['\\w', '\\W', '\\D', '\\S', '\\b']) await regexp(source, String.fromCharCode(unit));
  for (const unit of ['\ufffe', '\uffff']) for (const source of ['\\W', '\\D', '[^\\ufffe]', '.']) await regexp(source, unit);
  // Every built-in rule, run by the user who reads his own files.
  for (const command of COMMANDS) for (const mode of ['auto-run', 'headless', 'manual']) await record('approval', base({ arguments: JSON.stringify({ command }) }, 'never', { approvalMode: mode }), approve);
  for (const file of FILES) {
    await record('approval', base({ arguments: JSON.stringify({ path: file }) }, 'never', { approvalMode: 'headless' }), approve);
    for (const workingDirectory of ['/w', '/', 'C:\\W\\', '~']) await record('approval', { ...base({ arguments: JSON.stringify({ path: file }) }, { dynamic: { type: 'pathScopeAudit', policy: 'required' } }, { approvalMode: 'manual' }), workingDirectory, securityBlacklist: [] }, approve);
    await record('scopePath', { path: file }, (input: any) => normalizePathForScope(input.path));
  }
  for (const path of ['A:\\x', 'a:', 'Z:/..', 'z:/x/', '@:/x', '[:/x', '`:/x', '{:/x', '1:/x', 'AB:/x']) await record('scopePath', { path }, (input: any) => normalizePathForScope(input.path));
  for (const type of ['exact', 'prefix', 'wildcard', 'regex', 'other']) for (const url of ['ab', 'abc', 'xab', '']) await record('match', { match: { url: { type, pattern: 'ab' } }, arguments: { url } }, (input: any) => (InterventionChecker as any).matchesSecurityRule({ match: input.match }, input.arguments));
  for (const char of '$()+.?[\\]^{|}*:/-') for (const url of [char, 'x', '']) await record('match', { match: { url: char }, arguments: { url } }, (input: any) => (InterventionChecker as any).matchesSecurityRule({ match: input.match }, input.arguments));
  for (const pattern of ['git add:*', ':*', 'a:*:b', 'a:b', 'git add *']) for (const url of ['git add', 'git add:', 'git add:x', 'git add x', 'a', 'a:b', 'a:x:b', '']) await record('match', { match: { url: pattern }, arguments: { url } }, (input: any) => (InterventionChecker as any).matchesSecurityRule({ match: input.match }, input.arguments));
  // Every audit with every argument it reads, alone.
  const audit = (type: string, given: unknown, rest: object = {}) => record('approval', { ...base({ arguments: JSON.stringify(given) }, { dynamic: { type, policy: 'required' } }, { approvalMode: 'manual' }), securityBlacklist: [], enabledToolIds: ['files'], ...rest }, approve);
  for (const file of ['/tmp/x', '/w/a', '../a', 'C:', 'C:/', 'C', 'C:a']) for (const workingDirectory of ['/w', 'C:', 'C:/'])
    for (const given of [...['path', 'file_path', 'directory', 'oldPath', 'newPath', 'pattern', 'scope'].map((name) => ({ [name]: file })), { items: [{ oldPath: file }] }, { items: [{ newPath: file }] }]) await audit('pathScopeAudit', given, { workingDirectory });
  for (const workingDirectory of ['', undefined, '/w']) for (const file of ['/etc/x', '/w/x', 'x']) await audit('pathScopeAudit', { path: file }, { workingDirectory });
  for (const fallback of ['always', 'required', 'never', undefined]) for (const file of ['/etc/x', '/w/x']) await record('approval', { ...base({ arguments: JSON.stringify({ path: file }) }, { dynamic: { type: 'pathScopeAudit', policy: 'required', default: fallback } }, { approvalMode: 'manual' }), securityBlacklist: [], workingDirectory: '/w' }, approve);
  for (const empty of FALSY) for (const given of [{ scope: empty, path: 'x' }, { scope: '/etc', path: empty }, { items: [{ oldPath: empty, newPath: '/w/x' }] }, { items: [{ oldPath: '/w/x', newPath: empty }] }, { items: empty }]) await audit('pathScopeAudit', given, { workingDirectory: '/w' });
  for (const holdEmail of [true, false]) for (const given of [{ threadKey: 't' }, { threadKey: ' ' }, {}, null]) await audit('agentEmailOutboundAudit', given, { holdEmail });
  for (const regenerableOnly of [true, false, 'true', undefined]) await audit('cloudSandboxDeleteAudit', { regenerableOnly });
  for (const identifiers of [['files'], ['files____read'], ['files', 'web'], ['web'], [], undefined, [5]]) await audit('activateToolsAudit', { identifiers });
  const renamedTools = renamedBuiltinTools();
  const documents = (...names: string[]) => ({ api: names.map((name) => ({ name })) });
  for (const identifiers of [
    ...[...APPROVAL_FREE_TOOL_IDS, ...Object.keys(renamedTools), 'builtin-calculator____calculate', 'builtin-calculators', 'lobe-agent-documents', 'lobe-agent-documents____listDocuments'].map((id) => [id]),
    ['builtin-calculator', 'files'], ['builtin-calculator', 'web'], ['lobe-agent-documents', 'builtin-knowledge-base'], ['builtin-calculator', 5],
  ])
    for (const own of [undefined, {}, documents(), documents('listDocuments'), documents('listDocuments', 'searchKnowledgeBase')])
      await record('approval', { ...base({ arguments: JSON.stringify({ identifiers }) }, {}, { approvalMode: 'manual' }), manifests: { shell: { api: [{ name: 'run', humanIntervention: { dynamic: { type: 'activateToolsAudit', policy: 'required' } } }] }, ...(own && { 'lobe-agent-documents': own }) }, securityBlacklist: [], enabledToolIds: ['files'], renamedTools }, approve);
  const env = [{ connector: 'github' }, { name: 'N' }];
  const network = { allow: ['API.github.com ', ' '] };
  for (const manifest of [{}, { env }, { network }, { env, network }, { env: [{ connector: ' ' }] }, { network: { allow: [''] } }])
    for (const grant of [{ connectors: ['github'], hosts: ['api.github.com'] }, { connectors: ['github'], hosts: [] }, { connectors: [], hosts: ['api.github.com'] }, { workspaceId: 'ws', connectors: ['github'], hosts: ['api.github.com'] }])
      for (const given of [{ widgetId: 'w1', versionId: 'v1' }, { widgetId: 'w1', versionId: 'v2' }, { widgetId: 'w1' }, { versionId: 'v1' }]) await audit('dashboardDryRunAudit', given, { widget: { workspaceId: null, manifest }, grants: [grant] });
  for (const workspaceId of ['ws', 'other', null, undefined]) for (const granted of ['ws', null, undefined]) await audit('dashboardDryRunAudit', { widgetId: 'w1', versionId: 'v1' }, { widget: { workspaceId, manifest: { env } }, grants: [{ workspaceId: granted, connectors: ['github'], hosts: [] }] });
  for (let i = 0; i < rounds * 9; i++) {
    const source = pattern(2);
    if (!isLeftOut(source)) for (let n = 0; n < 2; n++) await regexp(source, subject());
    const single = matcher();
    await record('match', { match: { url: single }, arguments: { url: value() } }, (input: any) => (InterventionChecker as any).matchesSecurityRule({ match: input.match }, input.arguments));
    const dynamic = chance(0.4);
    const own = dynamic ? config : () => undefined;
    const call = { identifier: chance(0.9) ? 'shell' : pick(['gone', 'web']), apiName: pick(['run', 'run', 'other']), arguments: chance(0.06) ? pick(RAW) : JSON.stringify(chance(0.35) ? specific() : args()) };
    await record('approval', {
      call,
      manifests: { shell: { api: [{ name: 'run', ...(chance(0.8) && { humanIntervention: config() }) }], ...(chance(0.3) && { humanIntervention: own() }) }, web: {} },
      userConfig: user(),
      ...maybe({ securityBlacklist: () => (chance(0.5) ? [] : blacklist()) }, 0.7), ...maybe({ workingDirectory: () => pick(['/w', '/w/', 'C:\\w', '', '/']), holdEmail: () => chance(0.3), widget, grants: () => some(2, grant) }, 0.8),
      enabledToolIds: ['files'],
    }, approve);
  }
  process.exit(0);
})();
