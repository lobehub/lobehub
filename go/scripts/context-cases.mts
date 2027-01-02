/** Random conversations for record-contexts.mts, as the server would describe them. */

type Any = any;

const WORDS = [
  'hello', 'read the file', 'report', '中文消息', 'naïve café', 'İstanbul', '😀', '👩‍💻', 'a < b && c > d', '"quoted"', "it's", '{{date}}', '{{ time }}', '{{model}}', '{{unknown}}', '{{{locale}}}',
  '{{timezone}}', '{{username}}', '{{language}}', '{{nested}}', '{{', '}}', '$&', '$1', '\ud83d', '\ude00', '\u2028', '\u00a0', 'tab\there', 'line\nbreak', '\r\n', '\\_escaped\\_', '`code`', '**bold**', '<tag attr="1">', '</tag>', '&amp;',
  'install skill', '安装', 'summarize', 'revenue 2026', 'Current date: 2020-01-02', '[link](https://example.com/a)', '...', '，。', 'é', 'e\u0301', '\u0000', '\u200b', 'NaN', 'null', '0',
];
const RARE_WORDS = ['iso', 'timestamp', 'provider', 'shellSyntaxGuidance', 'sandbox_session_files', 'sandbox_workspace', 'constructor', 'toString', 'isPrototypeOf', 'hasOwnProperty', 'session_date', 'weekday', 'hour', 'homePath', 'odd', 'hostname', 'workingDirectory', 'platform', 'arch', 'defaultShell', 'desktopPath', 'documentsPath', 'downloadsPath', 'musicPath', 'picturesPath', 'userDataPath', 'videosPath', 'datetime', 'day', 'month', 'year', 'minute', 'second'].map((name) => `{{${name}}}`);
const URLS = [
  'https://lobehub.com/skills/pdf-tools', 'https://market.lobehub.com/api/v1/skills/a.b-c/download', 'https://lobehub.com/zh-cn/skills/skill.md', 'https://example.com/SKILL.md?x=1', 'https://github.com/acme/skills/tree/main/x',
  'https://github.com/acme/tool', 'https://skills.example.com:8080/a/../b.zip#top', 'http://user@skillful.dev:80/x', 'https://example.com/archive.zip', 'https://github.com/acme/skill-pack.', 'https://lobehub.com/blog/skills-intro', 'http://127.0.0.1:3210/skill/a.png',
  'https://example.com/%2e%2e/skill', 'https://EXAMPLE.com/Skill', 'http://[::1]/skill', 'https://a:b@h:99999/skill', 'https://example.com/a/./skill', 'https://lobehub.com/./skills/pdf-tools', 'https://github.com/acme/./skills/tree/main/x', 'https://ex[ample.com/skill', 'https://h:8x/skill', 'https://h:/skill', 'https://h:80/skill', 'http://h:443/skill', 'https://example.com?skill', 'https://example.com/../skill/..',
];
const AGENTS = ['agt_main', 'agt_two', 'agt_three'];
const TOOLS: [string, string[]][] = [
  ['lobe-local-system', ['readFile', 'writeFile', 'editFile', 'runCommand', 'getCommandOutput', 'listFiles']],
  ['lobe-cloud-sandbox', ['readFile', 'writeFile', 'editFile', 'runCommand', 'executeCode']],
  ['lobe-web-browsing', ['search', 'crawlSinglePage', 'crawlMultiPages']],
  ['lobe-browser', ['snapshot', 'readPage', 'click']],
  ['lobe-message', ['readMessages', 'searchMessages', 'sendMessage']],
  ['lobe-activator', ['activateTools', 'activateSkill']],
  ['builtin-skills', ['activateSkill', 'readReference']],
  ['lobe-skills', ['activateSkill']],
  ['builtin-knowledge-base', ['readKnowledge', 'searchKnowledgeBase']],
  ['lobe-agent-documents', ['readDocument', 'createDocument', 'listDocuments']],
  ['builtin-attachments', ['readAttachment']],
  ['lobe-agent', ['createTodos', 'updateTodos', 'clearTodos', 'createPlan']],
  ['builtin-group-management', ['broadcast', 'speak', 'executeTask', 'executeTasks', 'vote']],
  ['builtin-page-agent', ['modifyNodes']],
  ['builtin-skill-store', ['importSkill', 'importFromMarket']],
  ['lobe-a2ui', ['render']],
  ['builtin-agent-mail', ['sendMail']],
  ['my mcp/server', ['do it', 'a-very-long-api-name-that-goes-over-the-limit-of-names']],
  ['forty-characters-long-identifier-of-tool', ['an-api-name-that-gets-replaced-by-its-hash']],
  ['custom-plugin-with-a-really-long-identifier-1234567890', ['fetchEverythingFromEverywhere', 'fetchE']],
];
const MODELS: [string, string][] = [
  ['openai', 'gpt-5.5'], ['anthropic', 'claude-opus-4-8'], ['deepseek', 'deepseek-v4-pro'], ['google', 'gemini-3.5-flash'], ['lobehub', 'gpt-5.4-nano'], ['bedrock', 'claude-sonnet-4-6'],
  ['my-provider', 'gemini-3.8-flash'], ['openrouter', ' spaced model '], ['chatgpt', 'gpt-5.5-codex'], ['moonshot', 'kimi-k2'],
];
const ZONES = ['Asia/Shanghai', 'America/New_York', 'UTC', 'Asia/Kolkata', 'Europe/London', '+05:30', '-0330', 'Local', 'Pacific/Chatham'];
const MESSAGE_FIELDS = ['parentId', 'threadId', 'groupId', 'topicId'];

/** Settings of a custom model from when "off" was still "no_think". */
const SAVED_EFFORTS: Any[] = [
  { controlsThinking: true, default: 'no_think', levels: ['no_think', 'low', 'high'] }, { levels: ['no_think', 'low', 'high'] },
  { default: 'high', levels: ['no_think', 'none', 'high'] }, { controlsThinking: true, levels: ['no_think'] }, { default: 'no_think', levels: ['low', 'high'] },
];
/** Every way to have picked an effort, on every way to have declared it. */
export const effortRequests = (): [Any, Any][] => {
  const now = [undefined, { default: 'high', levels: ['none', 'low', 'high'] }, { controlsThinking: true, default: 'none', levels: ['none', 'high'] }];
  const model = 'hy4-flash';
  return [...now, ...SAVED_EFFORTS].flatMap((own) => [undefined, { default: 'no_think', levels: ['no_think', 'high'] }, { default: 'none', levels: ['none', 'high'] }].flatMap((other) =>
    ['no_think', 'none', undefined, 'high'].flatMap((reasoningEffort) => ['card', 'row'].map((from): [Any, Any] => [
      { agent: { chatConfig: {} }, model, provider: 'my-provider' },
      {
        cards: [{ id: model, providerId: 'my-provider', ...(from === 'card' && { reasoningEffort: own }) }, { id: model, providerId: 'hunyuan', reasoningEffort: other }],
        model, provider: 'my-provider', reasoningConfig: { reasoningEffort }, ...(from === 'row' && { userModelRow: { reasoningEffort: own } }),
      },
    ]))));
};

export class Cases {
  private state: number;
  private serial = 0;
  /** Makes most long results web pages. */
  webby = false;
  /** Never writes files, so that reads replace reads. */
  unwritten = false;
  /** Reads documents often. */
  reading = false;
  /** Makes most calls work on files. */
  files = false;
  /** How likely a history has hundreds of small web results. */
  flood = 0.003;
  clock = Date.UTC(2026, 11, 20, 3, 4, 5, 678);

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  random = () => {
    this.state = (this.state + 0x6d_2b_79_f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), this.state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  int = (max: number) => Math.floor(this.random() * max);
  chance = (p: number) => this.random() < p;
  pick = <T,>(items: readonly T[]) => items[this.int(items.length)];
  some = <T,>(max: number, make: (i: number) => T, min = 0) =>
    Array.from({ length: min + this.int(max - min + 1) }, (_, i) => make(i));
  /** Each optional field is there or not. */
  opt = (p: number, fields: Record<string, () => unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [key, make] of Object.entries(fields)) if (this.chance(p)) out[key] = make();
    return out;
  };
  words = (max = 5, min = 1) => this.some(max, () => (this.chance(0.08) ? this.pick(URLS) : this.chance(0.02) ? this.pick(RARE_WORDS) : this.pick(WORDS)), min).join(this.pick([' ', ' ', '\n', '']));
  style = () => this.pick([null, '', ' ', ' short & <dry>\n', this.words(3)]);
  blankish = () => this.pick(['', ' ', '\n', this.words(3), this.words(3), this.words(4), this.words(4)]);
  id = (prefix: string) => `${prefix}_${(this.serial++).toString(36)}`;
  hex = (length: number) => this.some(length, () => this.int(16).toString(16), length).join('');
  tick = (max = 90_000) => (this.clock += 1 + this.int(max));
  date = (shift = 0) => new Date(this.clock - shift).toISOString();
  /** Dates come as numbers or in one of the forms the database driver and JSON give. */
  stamp = (millis = this.clock): unknown => {
    const iso = new Date(millis).toISOString();
    return this.pick([millis, millis, iso, iso, iso.replace('T', ' ').replace('Z', '+00'), iso.slice(0, 19).replace('T', ' ')]);
  };
  filler = (length: number) => {
    const unit = `${this.words(3)} ${this.int(1000)} `;
    return unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
  };

  // --- messages ---

  attachments = () => {
    const url = () => this.pick(['https://cdn.example.com/f/a.png', 'http://127.0.0.1:3210/a.png', 'data:image/png;base64,AAAA', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:;base64,AA', 'data:image/tiff;base64,', 'data:image/svg+xml,%3Csvg/%3E', 'HTTPS://x.dev/y', 'relative/a.png', 'https://127.0.0.1/x']);
    return this.opt(0.3, {
      imageList: () => this.some(3, () => ({ alt: this.words(2), id: this.pick(FILE_IDS), url: url(), ...this.opt(0.3, { mimeType: () => this.pick(['image/png', 'image/svg+xml', 'IMAGE/SVG+XML; charset=utf-8', '']) }) })),
      videoList: () => this.some(2, () => ({ alt: 'clip', id: this.pick(FILE_IDS), url: 'https://cdn.example.com/v.mp4' })),
      audioList: () => this.some(2, () => ({ alt: 'voice', id: this.pick(FILE_IDS), url: 'https://cdn.example.com/a.mp3', ...this.opt(0.5, { codec: () => 'opus', durationMs: () => this.pick([1200, 12.5, 0, -1, null, '9']), mimeType: () => 'audio/mpeg' }) })),
      fileList: () => this.some(3, () => ({
        fileType: this.pick(['text/plain', 'application/pdf']), id: this.pick(FILE_IDS), name: this.words(2), size: this.int(9999), url: url(),
        ...this.opt(0.7, { content: () => (this.chance(0.12) ? this.longText() : this.words(6)), originalCharCount: () => this.pick([5, 900_000, undefined]) }),
      })),
    });
  };
  /** Around the limits where a file or a line is cut. */
  longText = () => {
    const line = this.pick([80, 3990, 4000, 4100, 9990, 12_000]);
    const total = this.pick([3000, 5000, 100_000, 100_010]);
    const lines: string[] = this.chance(0.3) ? ['x'] : [];
    for (let size = 0; size < total; size += line + 1) lines.push(this.pick(['a', 'ab ', '中', '😀']).repeat(line).slice(0, Math.min(line, total - size)));
    return lines.join('\n');
  };

  content = (parts = 0.12): unknown => {
    if (this.chance(0.01)) return this.some(9, () => (this.chance(0.5) ? this.pick(URLS) : this.address()), 5).join(' ');
    if (!this.chance(parts)) return this.pick([this.words(6), this.words(6), this.words(8), this.words(3), '']);
    return this.some(4, () =>
      this.pick<unknown>([
        { text: this.words(4), type: 'text' }, { text: this.words(2), type: 'text' }, { image_url: { url: 'https://cdn.example.com/i.png' }, type: 'image_url' }, { type: 'file', file_url: { url: 'https://x' } },
      ]), 1);
  };

  /** Addresses at the edges of what the URL class accepts. */
  address = (): string => {
    const host = this.pick(['a.dev', 'Skills.DEV', '1.2.3', '1.2.3.4', '1.2.3.400', '1.2.3.4.5', '0x7f.1', '0x', '08.1', '010.1', '1.', '1..', '.1', 'v1.2', '99999999999', '4294967295', 'a b', 'a_b', '-a-', 'a..b', 'a%41', 'a\u007f', 'a\u0001', '1.0xg', '0x1g', '1.+2', 'lobehub.com', 'x.lobehub.com.', '', '..', '*.a']);
    const port = this.pick(['', '', '', '', ':', ':80', ':443', ':0443', ':65536', ':8a', ':-1', ':1:2']);
    const path = this.some(4, () => this.pick(['skill', 'a', '..', '.', '%2E', '.%2e', '%2e.', '', '...', 'x.zip', 'skill.md', '..\u0000', '\u0001', '%00', '\\skill', '😀', '\ud83d', ';p=1', '?skill', '#skill'])).join('/');
    return `${this.pick(['http', 'https'])}://${this.pick(['', '', '', '/', '\\', 'u@', 'u:p@', 'skill@', '@'])}${host}${port}${this.pick(['/', '/', '\\', ''])}${path}`;
  };

  references = () => [
    ...this.some(2, () => `${this.pick(['<', '\\<'])}refer_topic ${this.pick(['', 'name="T" '])}id="${this.pick(TOPICS)}"${this.pick(['>', '/>', ' />'])}`),
    ...this.some(2, () => `<refer_document name="${this.pick(['', 'Plan'])}" id="${this.pick(DOCS)}" />`),
  ].join(this.pick([' ', '\n']));

  selected = () => `<!-- SYSTEM CONTEXT (NOT PART OF USER QUERY) -->\n<context.instruction>following part contains context information injected by the system. Please follow these instructions:\n\n1. Always prioritize handling user-visible content.\n2. the context is only required when user's queries rely on it.\n</context.instruction>\n<selected_${this.pick(['skill', 'skill', 'tool'])}_context>\n${this.pick([`identifier="skl_a"\n${SKILL_TEXT}`, 'identifier="skl_b"\nBeta body', '{{date}} body'])}\n</selected_${this.pick(['skill', 'skill', 'tool'])}_context>\n<!-- END SYSTEM CONTEXT -->`;

  userMetadata = (): Any =>
    this.opt(0.13, {
      agentSender: () => ({ agentId: this.pick([...AGENTS, '']), ...this.opt(0.7, { name: () => this.words(2), title: () => 'Helper', topicId: () => 'tpc_9' }) }),
      contextSelections: () => this.some(3, this.selection),
      localSystemToolSnapshots: () => this.some(2, () => ({ apiName: 'readFile', capturedAt: this.date(), identifier: 'lobe-local-system', snapshotId: this.id('snap'), success: true, toolCallId: this.id('call'),
        ...this.opt(0.7, { arguments: () => ({ path: '/a/b.ts', loc: [0, 20] }), content: () => this.words(4), error: () => ({ message: 'denied' }), state: () => ({ path: '/a/b.ts' }) }) })),
      pageSelections: () => this.some(2, () => ({ content: this.words(3), id: this.id('sel'), pageId: 'page_1', ...this.opt(0.5, { startLine: () => 3, endLine: () => 9, xml: () => '<p id="1">x</p>', title: () => 'Page', lineRange: () => ({ startLine: 7 }) }) })),
      sentAt: () => ({ time: this.pick(['2026-12-20T11:04:05+08:00', '2026-02-31T00:00:00Z', '0001-01-01', '2026-1x-20T11:04:05Z', 'soon', '']), ...this.opt(0.6, { timezone: () => this.pick(ZONES) }) }),
      sourceDevice: () => ({ id: this.pick(['dev_1', '']), ...this.opt(0.6, { name: () => this.words(2), platform: () => 'darwin' }) }),
      steer: () => true,
      subAgentCallback: () => ({ name: this.words(2), status: this.pick(['completed', 'failed']), threadId: 'thd_1' }),
      compare: () => true,
    });
  selection = (): Any => {
    const base = { content: this.words(5), id: this.id('sel'), ...this.opt(0.4, { title: () => this.words(2), lineRange: () => ({ startLine: 4, ...this.opt(0.6, { endLine: () => 8 }) }) }) };
    return this.pick<Any>([
      { ...base, source: 'page', pageId: 'page_1', ...this.opt(0.5, { xml: () => this.pick([base.content, '<p id="1">x</p>', '']) }) },
      { ...base, source: 'code', filePath: 'src/a.ts', ...this.opt(0.5, { language: () => 'ts', side: () => 'additions', workingDirectory: () => '/w "d"' }) },
      { ...base, source: 'text' },
      { ...base, source: 'message', messageId: 'msg_q', ...this.opt(0.7, { senderName: () => this.words(2), surrounding: () => this.pick([base.content, this.words(8)]) }) },
      { ...base, source: 'mcpApp', identifier: 'my mcp/server', ...(this.chance(0.1) && { content: 'x'.repeat(33_000) }) },
      { ...base, source: 'element', element: { selector: '#a', tag: 'div' } },
    ]);
  };

  user = (group: boolean): Any => {
    const metadata = this.userMetadata();
    const text = this.content();
    const editor = this.opt(0.1, { editorData: () => ({ root: { children: [{ children: [{ actionCategory: this.pick(['skill', 'tool', 'credential', 'command']), type: 'action-tag' }], type: 'paragraph' }], type: 'root' } }) });
    const extra = [this.chance(0.15) ? this.references() : '', this.chance(editor.editorData ? 0.6 : 0.07) ? this.selected() : ''].filter(Boolean).join('\n');
    // The time a provider keeps its cache.
    if (this.chance(0.08)) this.clock += this.pick([300_000, 3_600_000]);
    else this.tick();
    return {
      content: typeof text === 'string' && extra ? `${text}\n${extra}` : text,
      createdAt: this.stamp(),
      id: this.chance(0.97) ? this.id(this.chance(0.03) ? 'msg😀' : 'msg') : undefined,
      role: 'user',
      updatedAt: this.stamp(),
      ...this.attachments(),
      ...editor,
      ...this.opt(0.05, { meta: () => ({ avatar: 'x' }), name: () => 'someone', targetId: () => 'agt_two' }),
      ...(Object.keys(metadata).length > 0 && { metadata }),
      ...(group && this.opt(0.3, { agentId: () => this.pick(AGENTS), groupId: () => 'grp_1' })),
    };
  };

  /** Some of LobeHub's tools had another name when a history was written. */
  recorded = (identifier: string) => (this.chance(0.3) ? identifier.replace(/^builtin-(?=knowledge|attach|group|page|skill)/, 'lobe-') : identifier);

  /** One tool call with the result it got. `size` makes results that trimming acts on. */
  call = (size: number, activate?: string[]): { result: Any; tool: Any } => {
    const [identifier, all] = activate ? (['lobe-activator', ['activateTools']] as const) : this.chance(this.reading ? 0.5 : 0.06) ? this.pick([['builtin-knowledge-base', ['readKnowledge']], ['lobe-agent-documents', ['readDocument']]] as const) : size > 0 && this.webby ? (['lobe-web-browsing', ['search', 'crawlSinglePage']] as const) : size > 0 && this.chance(0.8) ? this.pick(this.files ? TOOLS.slice(0, 2) : TOOLS.slice(0, 5)) : this.pick(TOOLS);
    const apis = this.unwritten ? all.filter((name) => name !== 'writeFile' && name !== 'editFile') : all;
    const apiName = size > 0 && this.files && this.chance(0.4) ? apis[0] : this.pick(apis);
    const path = this.pick(size > 0 ? ['/w/a.ts', '/w/b.md'] : ['/w/a.ts', '/w/b.md', 'c.txt']);
    const big = () => (this.chance(0.03) ? this.filler(this.pick([1000, 1001, 2000, 2001])) : size > 0 && this.chance(0.75) ? this.filler(200 + this.int(size)) : this.words(6));
    let args: Any = {};
    let state: Any;
    let content: unknown = big();
    switch (apiName) {
      case 'readFile': {
        args = this.pick([{ path }, { file_path: path }, {}, { path, loc: [this.int(3) * 50, 50 + this.int(4) * 50] }, { path, fullContent: true }, { path, loc: ['0', '99'] }, { path, loc: this.pick([['1', '50'], [null, true], ['x', 'y'], [false, 60]]) }]);
        state = this.pick([undefined, { path, loc: [0, 100 + this.int(3) * 100] }, { path, startLine: 1 + this.int(40), endLine: 40 + this.int(200), totalLines: 180 }, { endLine: 100 }, { endLine: 30 + this.int(90), totalLines: 100 }, { totalLines: 300, truncated: true }, { path, truncated: this.chance(0.5) }]);
        break;
      }
      case 'writeFile': {
        args = this.pick([{ content: big(), path }, { content: big(), file_path: path }, { content: big() }]);
        content = 'ok';
        break;
      }
      case 'editFile': {
        args = this.pick([{ file_path: path, new_string: big(), old_string: this.words(4) }, { path, replace: big(), search: big() }, { old_string: big() }]);
        content = 'ok';
        break;
      }
      case 'executeCode': {
        args = { code: big(), ...this.opt(0.5, { language: () => 'python' }) };
        break;
      }
      case 'search':
      case 'crawlSinglePage':
      case 'crawlMultiPages': {
        args = { query: this.words(3) };
        const root = apiName === 'search' ? 'searchResults' : 'crawlResults';
        const many = this.webby && this.chance(0.3) ? 150 : 5;
        const element = (): string => this.pick([
          () => `<${apiName === 'search' ? 'item' : 'page'} title="${this.words(1)}" url="https://e.com/${this.int(99)}">${big()} &lt;x&gt;</${apiName === 'search' ? 'item' : 'page'}>`,
          () => `<item url="https://e.com/${this.int(99)}" />`,
          () => `<error errorType="${'T'.repeat(this.pick([3, 300]))}" errorMessage="failed &amp; ${this.words(2)}" url="https://e.com" />`,
          () => `<guidance>${big()}</guidance>`,
          () => `<item url="https://e.com/?q=${'q'.repeat(this.pick([200, 300]))}">${this.words(3)}</item>`,
        ])();
        content = this.chance(0.05) ? `<${root}>${this.pick([big(), this.words(3)])} plain${this.pick(['', `<b>${big()}</b>`])}</${root}>` : this.chance(0.7) ? `<${root}>\n${this.some(many, element).join('\n')}\n</${root}>` : big();
        break;
      }
      case 'activateTools': {
        const ids = (activate ?? this.some(3, () => this.pick(TOOLS)[0])).map(this.recorded);
        args = { identifiers: ids };
        const skills = this.chance(0.25) ? this.some(2, () => this.pick([{ identifier: 'skl_a', name: 'Alpha' }, { name: 'alpha' }, { identifier: 'skl_b', name: 'beta' }, { identifier: 'nope' }]), 1) : undefined;
        state = {
          activatedTools: ids.map((id) => ({ identifier: id, name: id, apiCount: 1 })),
          ...(skills && { activatedSkills: skills }),
          ...this.opt(0.25, { alreadyActive: () => ['lobe-agent'], notFound: () => ['ghost', 'other'], notAvailable: () => [{ identifier: 'ghost', reason: 'offline' }, { identifier: 'x' }] }),
        };
        content = [`Activated: ${ids.join(', ')}`, ...(skills ?? []).map((s: Any) => (s.name?.toLowerCase() === 'alpha' ? SKILL_TEXT : 'Beta body')), this.chance(0.8) && this.words(2),
          this.pick(['', 'Already active: x', '\nAlready active: x']), this.pick(['', '\nNot available: ghost. It is offline.\nNot found: other'])].filter((line) => line !== false).join('\n');
        break;
      }
      case 'activateSkill': {
        const known = this.chance(0.6);
        args = { name: 'alpha' };
        state = this.pick([{ identifier: 'skl_a', name: 'Alpha' }, { name: 'ALPHA' }, { identifier: 'skl_a' }, {}, undefined]);
        content = known ? `${SKILL_TEXT}${this.pick(['', `\n${this.words(3)}`])}` : this.words(4);
        break;
      }
      case 'readKnowledge': {
        args = { fileIds: this.some(2, () => this.pick(FILE_IDS)) };
        state = { files: this.some(2, () => ({ fileId: this.pick(FILE_IDS) })) };
        break;
      }
      case 'readDocument': {
        args = this.pick([{ id: this.pick(DOCS) }, { documentId: this.pick(DOCS) }]);
        state = this.chance(0.5) ? { id: this.pick(DOCS), ...(args.documentId && { source: 'library' }) } : undefined;
        // An id with no document, and one that was copied wrong or written as a link.
        if (state && this.chance(0.4)) state = this.pick([
          { ...state, notFound: true }, { ...state, notFound: 'yes' }, { ...state, requestedId: args.id ?? args.documentId }, { ...state, requestedId: ' ' }, { requestedId: args.id ?? args.documentId },
        ]);
        break;
      }
      default: {
        args = { value: this.words(2) };
      }
    }
    if (['readMessages', 'searchMessages', 'snapshot', 'getCommandOutput', 'render'].includes(apiName) && this.chance(0.6)) {
      state = { ...state, images: this.some(3, () => this.pick<Any>([
        { url: 'https://cdn.example.com/s.png', mediaType: 'image/png' }, { url: 'data:image/png;base64,AAAA' }, { url: 'https://cdn.example.com/s.avif', mediaType: 'image/avif; q=1' }, { url: 'ftp://no' }, { mediaType: 'image/png' }, null,
        { url: 'http://127.0.0.1:1/s.png' }, { url: 'data:image/svg+xml;base64,PHN2Zz4=' }, { url: 'https://cdn.example.com/s.svg', mediaType: 'image/svg+xml' },
        { url: 'https://app.example.com/f/file_a-1', mediaType: 'image/png' }, { url: 'HTTPS://app.example.com/F/file_b' }, { url: 'https://app.example.com/f/file_c', mediaType: 'image/svg+xml' }, { url: 'https://app.example.com/f/file_d?workspaceId=ws' },
      ])) };
      if (this.chance(0.5)) content = `${String(content).slice(0, 5000)} ![shot](https://cdn.example.com/s.png) ![[x](https://cdn.example.com/s.png)`;
    }
    // Tools name the documents whose text they return.
    if (this.chance(this.reading ? 0.5 : 0.2)) {
      const name = () => this.pick([...Object.keys(HELD), ...Object.keys(HELD), DOCS[3].toUpperCase(), 'docs_gone', 'file_gone', '6ba7b811-9dad-11d1-80b4-00c04fd430c8', 'DOCS_two', 'docs_', 'xdocs_two', '6ba7b810-9dad-11d1-80b4-00c04fd430c', `f${DOCS[3]}a`, 'ddocs_two-é', 'docs_twoé', '6ba7b810-9dad-11d1-80b4-6ba7b810-9dad-11d1-80b4-00c04fd430c8']);
      const where = this.int(4);
      if (where === 0 || where === 3) content = `${typeof content === 'string' ? content : ''} [${name()}](${name()})`;
      if (where === 1 || where === 3) state = { ...state, hits: this.some(3, () => ({ id: name() })) };
      if (where === 2) args = { ...args, value: name() };
    }
    const json = JSON.stringify(args);
    const id = this.chance(0.95) ? this.id('call') : 'call_same';
    const tool = {
      apiName, arguments: this.pick<unknown>([json, json, json, json, json, json, JSON.stringify(args, null, 2), json.replaceAll(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`), json.slice(0, -1), json.slice(0, json.length / 2), '', 'nonsense', this.chance(0.3) ? args : json]), id, identifier: this.recorded(identifier), type: this.pick(['builtin', 'builtin', 'default', 'plugin', 'mcp server', undefined]),
      ...this.opt(0.1, { thoughtSignature: () => 'sig' }),
    };
    const result = {
      content: this.chance(0.05) ? this.content(0.6) : this.chance(0.05) ? this.pick(['', null, '  ']) : content,
      state: this.chance(0.06) ? { ...state, status: 'pending' } : this.chance(0.06) ? { ...state, finishedAt: this.stamp(this.clock + this.int(400_000)) } : state,
      ...this.opt(0.06, { error: () => this.pick<unknown>([{ message: 'tool failed', type: 'x' }, { type: 'no message' }, 'text']) }),
    };
    return { result, tool };
  };

  answer = (): Any => ({
    content: this.pick<() => unknown>([() => this.words(6), () => this.words(6), () => this.words(6), () => '', () => null, () => '...', () => JSON.stringify([{ text: this.words(3), type: 'text', thoughtSignature: 's' }, { image: 'https://i.example/x.png', type: 'image' }, { type: 'other' }]), () => (this.chance(0.4) ? '[null]' : '[]')])(),
    ...this.opt(0.12, {
      reasoning: () => this.pick<Any>([{ content: this.words(4) }, { content: this.words(2), signature: 'sig_1' }, { signature: 'sig_2' }, { content: JSON.stringify([{ text: 'think', type: 'text' }, { image: 'data:x', type: 'image' }, { type: 'z' }]), isMultimodal: true }, { responseItems: [{ id: 'rs_1' }] }, {}, null]),
      imageList: () => [{ alt: 'gen', id: 'img_1', url: this.pick(['https://cdn.example.com/g.png', 'http://127.0.0.1/g.png']) }],
      error: () => ({ message: 'boom', type: 'ProviderBizError' }),
    }),
  });

  toolRow = (tool: Any, result: Any, parentId: unknown): Any => {
    this.tick();
    return {
      content: result.content, createdAt: this.stamp(), id: this.chance(this.linked ? 0.9 : 0.06) ? tool.id : this.id('msg'), parentId, plugin: { apiName: tool.apiName, arguments: tool.arguments, identifier: tool.identifier, type: tool.type },
      ...(result.error !== undefined && { pluginError: result.error }), ...(result.state !== undefined && { pluginState: result.state }), role: 'tool', tool_call_id: tool.id,
      ...this.opt(0.04, { metadata: () => ({ agentCouncil: true }), toolsAdded: () => this.pick([[], ['x']]) }),
    };
  };

  /** An assistant message with its tool results, now and then with a broken pair. */
  /** Set for conversations made to test the history limit. */
  linked = false;
  turn = (group: boolean, size: number, id = this.id('msg'), parentId?: unknown, activate?: string[]): Any[] => {
    const agent = group ? this.pick(AGENTS) : undefined;
    const calls = this.chance(size > 0 ? 0.95 : 0.55) ? this.some(3, () => this.call(size), 1) : [];
    if (activate) calls.push(this.call(size, activate));
    this.tick();
    const metadata = this.opt(0.1, { isMultimodal: () => true, ...(this.chance(0.1) && { compare: () => true }), reactions: () => this.some(2, () => this.pick([{ emoji: '👍' }, { emoji: '' }])), compare: () => true });
    const assistant = {
      ...this.answer(), createdAt: this.stamp(), id, role: 'assistant', updatedAt: this.stamp(), ...(parentId ? { parentId } : {}),
      ...(calls.length > 0 && { tools: calls.map((call) => call.tool) }),
      ...(Object.keys(metadata).length > 0 && { metadata }),
      ...(agent && { agentId: agent }), ...this.opt(0.3, { model: () => 'gpt-5.5', provider: () => 'openai' }), ...this.opt(0.03, { tool_calls: () => [] }),
      ...this.opt(0.02, { plugin: () => ({ apiName: 'readDocument', arguments: '{"id":"doc_1"}', identifier: 'lobe-agent-documents' }) }),
    };
    let rows = calls.map(({ result, tool }) => ({ ...this.toolRow(tool, result, id), ...(agent && this.chance(0.7) && { agentId: agent }) }));
    if (this.chance(0.06)) rows = rows.slice(1);
    if (this.chance(0.05)) rows.reverse();
    if (this.chance(0.04) && rows[0]) rows.push({ ...rows[0], id: this.id('msg') });
    if (this.chance(0.03)) rows.unshift({ content: 'orphan {{date}}', id: this.id('msg'), role: 'tool', tool_call_id: 'call_gone', name: this.pick(['lobe-activator____activateTools', 'odd', undefined]) });
    if (this.chance(0.02)) return [...rows, assistant];
    if (this.chance(size > 0 ? 0.08 : 0.03) && calls.length > 0) {
      const { tools, ...rest } = assistant as Any;
      return [{ ...rest, tool_calls: tools.map((tool: Any) => ({ function: { arguments: tool.arguments, name: `${tool.identifier}${this.pick(['____', '.'])}${tool.apiName}` }, id: tool.id, type: 'function' })) }, ...rows.map(({ plugin, ...row }: Any) => row)];
    }
    return [assistant, ...rows];
  };

  /** Shapes the app stores as one row. */
  special = (group: boolean): Any => {
    this.tick();
    const base = { content: '', createdAt: this.stamp(), id: this.id('msg'), updatedAt: this.stamp(), ...this.opt(0.2, { meta: () => ({ title: 'G' }), agentId: () => this.pick(AGENTS) }), ...this.opt(0.2, Object.fromEntries(MESSAGE_FIELDS.map((key) => [key, () => `${key}_1`]))) };
    const child = (): Any => {
      const calls = this.chance(0.5) ? this.some(2, () => this.call(0), 1) : [];
      return {
        ...this.answer(), id: this.id('msg'), ...this.opt(0.4, { model: () => this.pick(['claude-opus-5-6', 'gpt-5.5', '', null]), provider: () => this.pick(['anthropic', 'openai', '', null]) }), ...this.opt(0.3, { createdAt: () => this.stamp(), metadata: () => this.pick([{ isMultimodal: true }, { isMultimodal: true }, { reactions: [{ emoji: '🎉' }] }]) }),
        ...(calls.length > 0 && { tools: calls.map(({ result, tool }) => ({ ...tool, ...(this.chance(0.85) && { result: { ...result, id: this.id('msg'), ...this.opt(0.3, { createdAt: () => this.stamp() }) } }) })) }),
      };
    };
    const task = (): Any => ({ ...(this.linked && { parentId: 'msg_task' }), ...this.opt(0.5, Object.fromEntries(MESSAGE_FIELDS.map((key) => [key, () => `${key}_2`]))), content: this.pick([this.words(4), '', null]), id: this.id('msg'), role: 'task',
      ...this.opt(0.6, { agentName: () => this.words(2), metadata: () => ({ instruction: this.pick(['do $& {{content}} it', '']) }), meta: () => ({ avatar: '🤖' }) }) });
    return this.pick<() => Any>([
      () => ({ ...base, ...this.answer(), role: this.pick(['assistant', 'assistant', 'odd']), children: this.some(2, child, 1), tools: child().tools }),
      () => ({ ...base, children: this.some(3, child), role: this.pick(['assistantGroup', 'assistantGroup', 'supervisor']) }),
      () => ({ ...base, children: this.some(3, child, 1), role: 'assistantGroup' }),
      () => ({ ...base, members: this.some(3, () => (this.chance(0.3) ? { ...child(), children: this.some(2, child, 1), role: 'assistantGroup' } : { ...child(), role: 'assistant', ...this.opt(0.5, { agentId: () => this.pick(AGENTS), model: () => 'm', provider: () => 'p' }) })), role: 'agentCouncil', ...this.opt(0.5, { extra: () => ({ parentMessageId: 'msg_parent' }) }) }),
      () => ({ ...base, role: this.pick(['tasks', 'groupTasks']), tasks: this.some(3, task) }),
      () => ({ ...base, ...task() }), ...(this.linked ? [task, task, task] : []),
      () => ({ ...base, content: this.pick([this.words(6), this.words(6), '']), role: 'compressedGroup', ...this.opt(0.6, {
        metadata: () => ({ ...this.opt(0.6, { resources: () => this.opt(0.6, { readFiles: () => ['/a', '/b'], modifiedFiles: () => ['/c'], urls: () => ['https://u'], skills: () => ['alpha'] }), withheldDocumentReads: () => this.some(2, () => this.pick(DOCS)) }) }),
        compressedMessages: () => [this.user(group), ...this.turn(group, 0)], pinnedMessages: () => [this.user(group)],
      }) }),
      () => ({ ...base, content: this.blankish(), role: 'verify' }),
      () => ({ ...base, content: this.blankish(), metadata: { taskCallback: this.opt(0.6, { identifier: () => 'T-1', reason: () => 'error', taskId: () => 'tsk_1' }) }, role: 'taskCallback' }),
      () => ({ ...base, content: this.words(3), role: 'supervisor' }),
      () => ({ ...base, content: this.pick(['', '...', null]), role: 'assistant' }),
      () => ({ ...base, content: this.words(3), role: 'system' }),
    ])();
  };

  history = (length: number, group: boolean, size: number): Any[] => {
    const messages: Any[] = [];
    let last: unknown;
    while (messages.length < length) {
      const roll = this.random();
      if (messages.length === 0 || roll < (size > 0 ? 0.2 : 0.4)) messages.push(this.user(group));
      else if (roll < (this.linked ? 0.8 : size > 0 ? 0.23 : 0.52)) messages.push(this.special(group));
      else messages.push(...this.turn(group, size, undefined, this.chance(0.7) ? last : undefined));
      last = messages.at(-1).id;
    }
    if (this.chance(this.linked ? 0.1 : 0.003)) {
      // Two answers that each claim to follow the other.
      const [one, two] = [0, 1].map(() => this.turn(group, 0, undefined, undefined, ['b'])) as Any[][];
      for (const [turn, other] of [[one, two], [two, one]]) {
        const row = other.find((message) => message.role === 'tool');
        const own = turn.find((message) => message.role === 'assistant');
        if (row && own) Object.assign(own, { parentId: row.tool_call_id });
      }
      for (const message of [...one, ...two]) if (message.role === 'tool') message.id = message.tool_call_id;
      messages.push(...one, ...two);
    }
    if (this.chance(this.flood)) {
      const results = this.pick([700, 2300]);
      for (let i = 0; i < results; i++) {
        const id = this.id('call');
        messages.push({ content: '', id: this.id('msg'), role: 'assistant', tools: [{ apiName: 'search', arguments: '{}', id, identifier: 'lobe-web-browsing', type: 'builtin' }] },
          { content: `<searchResults>\n<item url="https://e.com/${i}">${'word '.repeat(80)}</item>\n</searchResults>`, id: this.id('msg'), plugin: { apiName: 'search', arguments: '{}', identifier: 'lobe-web-browsing' }, role: 'tool', tool_call_id: id });
      }
      messages.push(this.user(group));
    }
    return messages;
  };

  /**
   * Brings the closed part of a history close to the size trimming starts at,
   * with activated skills in it that are cut out first.
   */
  atTrimLimit = (messages: Any[], group: boolean, skill: string): Any[] => {
    const activated = this.some(3, () => {
      const call = { apiName: 'activateSkill', arguments: '{"name":"alpha"}', id: this.id('call'), identifier: this.pick(['builtin-skills', 'lobe-skills', 'lobe-activator']), type: 'builtin' };
      const answer = { content: '', createdAt: this.stamp(), id: this.id('msg'), role: 'assistant', tools: [call] };
      return [answer, this.toolRow(call, { content: skill, state: { identifier: 'skl_a', name: 'Alpha' } }, answer.id)];
    }, 1).flat();
    const padded = { apiName: 'fetchE', arguments: '{}', id: this.id('call'), identifier: 'my mcp/server', type: 'mcp' };
    const row = this.toolRow(padded, { content: '' }, 'msg_padded');
    const out = [this.user(group), ...activated, { content: '', createdAt: this.stamp(), id: 'msg_padded', role: 'assistant', tools: [padded] }, row, ...messages];
    this.tick(4_000_000);
    out.push(this.user(group));
    const size = (value: unknown) => (typeof value === 'string' ? value.length : value == null ? 0 : JSON.stringify(value).length);
    let closed = 0;
    for (const message of out.slice(0, Math.max(0, out.length - 20))) {
      if (message.role === 'tool') closed += (typeof message.content === 'string' ? message.content.length : 0) + 5000 * (message.pluginState?.images?.length ?? 0);
      else if (message.role === 'assistant') for (const tool of message.tools ?? []) closed += size(tool.arguments);
    }
    // With the skills counted, without them, and in between.
    const skills = (activated.length / 2) * (skill.length - 'Skill "Alpha" activated. Its full instructions are available in the system prompt.'.length);
    const wanted = 100_000 + this.pick([0, skills, skills, this.int(skills)]) + this.pick([-300, -1, 0, 0, 1, 300]);
    row.content = this.filler(Math.max(0, wanted - closed));
    return out;
  };

  // --- everything else in the input ---

  manifest = (index: number): Any => {
    const [identifier, apis] = TOOLS[index];
    return {
      api: this.chance(0.05) ? [] : apis.map((name) => ({ description: this.words(3), name, parameters: this.pick<Any>([{ properties: { a: { type: 'string' } }, required: ['a'], type: 'object' }, { properties: {}, type: 'object' }, { type: 'object', required: null }, undefined]) })),
      identifier, meta: this.opt(0.7, { title: () => this.words(2), description: () => this.words(4), avatar: () => 'x' }),
      ...this.opt(0.6, { systemRole: () => `${this.words(4)}\nCurrent date: 2026-01-01`, type: () => this.pick(['builtin', 'default', 'mcp']) }),
    };
  };
  /** Tools that are switched on one by one, with definitions that stay the same. */
  activatable = () => {
    const all = TOOLS.map((_, index) => this.manifest(index));
    const few = this.chance(0.25);
    const on = new Set(all.filter((manifest) => this.chance(few ? 0 : manifest.identifier === 'lobe-activator' ? 0.95 : 0.2)));
    return {
      activate: () => {
        const ids = this.some(3, () => this.pick(all), 1).filter((manifest, index, list) => list.indexOf(manifest) === index);
        for (const manifest of ids) on.add(manifest);
        return ids.map((manifest) => manifest.identifier);
      },
      change: () => {
        const index = this.int(all.length);
        const next = this.manifest(index);
        if (on.delete(all[index])) on.add(next);
        all[index] = next;
      },
      config: () => ({ manifests: [...on], tools: [...on].map((manifest) => manifest.identifier) }),
    };
  };
  tools = (): Any => {
    const picked = TOOLS.map((_, i) => i).filter(() => this.chance(0.4));
    return { manifests: picked.map(this.manifest), tools: picked.map((i) => TOOLS[i][0]), ...this.opt(0.05, { disabledToolIdentifiers: () => this.pick([[], ['lobe-message', 'my mcp/server', 'builtin-page-agent']]) }) };
  };

  document = (): Any => {
    const rule = (): Any => this.pick<Any>([
      { rule: 'always' }, { keywords: this.some(3, () => this.pick(['report', 'HELLO', '中文', 'zzz', ''])), keywordMatchMode: this.pick(['any', 'all', undefined]), rule: 'by-keywords' }, { regexp: this.pick(['repo.t', '^hello', '(a+)+', '[', '安装|install', '\\d{4}', 'é$', 'a{2,}', 'l{1,2}o', '(?<g>r)e', '(?:he|x){2}', '(?=h)h', 'x{,3}', '(a)\\1', '(a)\\9', 'a{99999999999}', '[\\]h]+e', '(?<=h)e', '(?<g', 'a{2', 'a{3,1}', '(a|b)*', 'a+?b', ')', '\\k<g>', '(h|r)e', 'a{b}', 'a{1,b}', '(?i:H)', 'a*', 'he?', '(h', 'x{1,b}', 'x{9']), rule: 'by-regexp' },
      { rule: 'by-time-range', timeRange: this.pick([{ from: '2026-01-01' }, { to: '2026-01-01' }, { from: '2026-01-01T00:00:00Z', to: '2027-01-01' }, {}, undefined, { from: 'garbage' }]) }, { maxTokens: this.pick([3, 0, 1000]), priority: this.int(3) }, { priority: 5 },
    ]);
    const parent = this.chance(0.35) ? this.pick([['fld_1', 'Folder'], ['fld_2', 'F'.repeat(70)], ['fld_3', '']]) : undefined;
    return {
      filename: this.pick(['notes.md', 'plan.md', 'SOUL.md']),
      ...this.opt(0.7, {
        content: () => this.words(8), contentCharCount: () => this.pick([0, 12, 999, 1000, 1050, 9999, 10_500, 999_999, 1_000_000, 2_500_000]), createdAt: () => this.date(100_000 - this.int(200_000)), id: () => this.pick(DOCS),
        policyLoad: () => this.pick(['always', 'always', 'progressive', 'progressive', 'disabled', 'disabled']), title: () => this.pick([this.words(2), 'T'.repeat(61), '']), updatedAt: () => this.date(this.int(9e9)),
      }),
      ...this.opt(0.4, { loadPosition: () => this.pick(['before-first-user', 'before-first-user', 'before-system', 'system-append', 'system-replace', 'after-first-user', 'context-end']), loadRules: rule, policyLoadFormat: () => this.pick(['file', 'raw']), sourceType: () => this.pick(['web', 'agent', 'file']), description: () => 'd' }),
      ...(parent && { parentId: parent[0], folderTitle: parent[1], ...this.opt(0.5, { parentKind: () => this.pick(['document', 'folder']) }) }),
    };
  };

  skill = (): Any => this.pick<Any>([
    { content: SKILL_TEXT, description: 'First', identifier: 'skl_a', name: 'Alpha', activated: this.chance(0.7) }, { description: 'Second "x" <y>', identifier: 'skl_b', name: 'beta', content: 'Beta body', activated: this.chance(0.4) },
    { description: this.words(6), identifier: 'skl_c', location: '/w/skills/c/SKILL.md', name: 'gamma', source: this.pick(['project', 'device']) }, { description: '', identifier: 'skl_d', name: 'delta', source: 'user' },
  ]);
  manySkills = (): Any[] => {
    const length = this.pick([200, 900, 3000]);
    return Array.from({ length: this.pick([60, 400, 1000, 1700]) }, (_, i) => ({ description: `skill ${i}  does ${'things\n '.repeat(this.int(length) / 8)}`, identifier: `skl_${i}`, name: `name-${i}`, ...(i % 7 === 0 && { location: `/w/${i}/SKILL.md`, source: 'project' }) }));
  };

  official = () => this.some(4, () => ({ identifier: this.pick(['a-tool', 'b']), name: this.words(2), type: this.pick(['builtin', 'composio', 'lobehub-skill', 'odd']), ...this.opt(0.5, { description: () => this.words(3), enabled: () => this.chance(0.5), installed: () => this.chance(0.5) }) }));

  bot = (): Any => ({
    platformName: this.pick(['Discord', 'WeChat', 'Slack']), supportsMarkdown: this.chance(0.5),
    ...this.opt(0.45, {
      canReadHistory: () => this.chance(0.5), seesOnlyAddressedMessages: () => this.chance(0.7), currentChannel: () => ({ id: this.pick(['C<1>', '']), platformId: 'discord' }), named: () => true, standDown: () => true, wakeKind: () => this.pick(['followup', 'mention']),
      duty: () => this.pick([{ helpful: true }, { matched: 'watch "CI"' }, {}]), openingReply: () => this.blankish(), replyStyle: () => this.blankish(),
      followup: () => this.opt(0.7, { score: () => this.pick([0.5, 0.875, 1, 0.005]), participants: () => this.some(3, () => ({ name: this.words(1), ...this.opt(0.4, { isBot: () => true, isOwner: () => true }) })) }),
      recentChannelHistory: () => ({ topics: this.some(3, () => ({ id: this.pick(['tpc_1', '']), name: this.words(2), ...this.opt(0.5, { createdAt: () => '2026-12-01', description: () => this.blankish(), lastUserMessage: () => this.blankish() }) })) }),
      replyEmojis: () => this.some(3, () => ({ emoji: this.pick([':a:', '<:b:1>', ' ', 'x\ny', '`c`', ' :d: ']), ...this.opt(0.6, { usage: () => this.words(4) }) })), warnings: () => this.some(2, () => this.words(3)),
    }),
  });

  memories = (): Any =>
    this.opt(0.6, {
      activities: () => this.some(2, () => ({ id: this.pick(['mem_1', undefined]), narrative: this.words(3) })),
      contexts: () => this.some(2, () => this.opt(0.7, { id: () => 'mem_2', title: () => this.words(2), description: () => this.words(3) })),
      identities: () => this.some(3, () => this.opt(0.6, { id: () => 'mem_3', description: () => this.words(3), role: () => 'dev', type: () => 'work', capturedAt: () => this.pick<unknown>([this.date(), 'bad']) })),
      persona: () => this.opt(0.7, { id: () => 'persona_1', narrative: () => this.words(4), tagline: () => this.words(2) }),
      preferences: () => this.some(2, () => this.opt(0.7, { id: () => 'mem_4', conclusionDirectives: () => this.words(3) })),
    });

  fragment = (): Any => ({
    content: this.chance(0.4) ? { text: this.words(4), type: 'text' } : { sections: this.some(3, () => {
      const format = this.pick(['json', 'compact_json', 'text']);
      return { format, tag: 'part', value: format === 'text' ? this.words(3) : this.pick<unknown>([{ a: [1, '<b>', null], c: {} }, [], 1.5e21, '<x>', true]) };
    }), type: 'sections' },
    placement: this.pick(['stable_prefix', 'virtual_tail', 'virtual_tail']), ...this.opt(0.4, { presentation: () => this.pick(['message', 'tool_result']) }),
    wrapper: { tag: this.pick(['', 'api_context', 'graph node/中', 't'.repeat(70)]), ...this.opt(0.4, { attributes: () => ({ source: 'a "b" <c>', n: '1' }) }) },
  });

  page = (): Any => ({ metadata: { title: this.words(2), ...this.opt(0.5, { charCount: () => 5, lineCount: () => 2 }) }, ...this.opt(0.7, { markdown: () => this.words(5), xml: () => '<root id="r"/>' }) });
  initialContext = (): Any =>
    this.opt(0.25, {
      activeTopicDocument: () => ({ documentId: this.pick([...DOCS, '']), ...this.opt(0.5, { agentDocumentId: () => 'ad_1', snapshot: this.page, title: () => this.pick([this.words(2), null]) }) }),
      goalOverview: () => ({ findings: this.some(2, () => this.words(3)), goal: { status: 'running', title: this.words(2), ...this.opt(0.5, { requirement: () => this.blankish() }) }, pendingDecisions: this.some(2, () => ({ question: this.words(3) })),
        tasks: this.some(3, () => ({ attempts: this.int(3), status: 'done', title: this.words(2), ...this.opt(0.7, { seq: () => this.int(4) }) })), ...this.opt(0.7, { goalId: () => 'goal_1' }) }),
      projectContext: () => ({ contextPrompt: this.pick([this.words(4), '']) }),
      taskManager: () => ({ contextPrompt: this.words(4) }),
    });

  topicReferences = () => this.some(3, () => ({ topicId: this.pick(TOPICS), ...this.opt(0.5, { topicTitle: () => this.words(2), summary: () => this.words(5), recentMessages: () => this.some(3, () => ({ content: this.words(3), role: this.pick(['user', 'assistant', 'tool']) })) }) }));
  documentReferences = () => this.some(3, () => ({ documentId: this.pick(DOCS), ...this.opt(0.6, { content: () => this.words(5), title: () => this.words(2) }), ...this.opt(0.2, { earlierTurn: () => true, truncated: () => true }), ...this.opt(0.3, { notFound: () => this.chance(0.8) }) }));

  group = (): Any => ({
    ...this.opt(0.85, { agentMap: () => (this.chance(0.9) ? Object.fromEntries(AGENTS.slice(0, 2 + this.int(2)).map((id, i) => [id, { name: this.words(2), role: i === 1 ? 'supervisor' : 'participant' }])) : {}), currentAgentId: () => this.pick(AGENTS), currentAgentName: () => this.words(2), currentAgentRole: () => this.pick(['supervisor', 'participant']) }),
    ...this.opt(0.6, { groupTitle: () => this.words(2), members: () => AGENTS.map((id) => ({ id, name: this.words(1), role: 'participant' })), systemPrompt: () => this.words(5) }),
  });

  management = (): Any =>
    this.opt(0.5, {
      availableAgents: () => this.some(3, () => ({ id: this.pick(AGENTS), title: this.pick([this.words(1), '', 'Writer']), ...this.opt(0.6, { description: () => this.words(3), name: () => this.pick([' ', 'Ada', 'Ada Writer', 'AdaWriter', 'Writer', '']) }) })),
      availableAgentsHasMore: () => true,
      availablePlugins: () => this.official().map((tool: Any) => ({ ...tool, type: this.pick(['builtin', 'composio', 'lobehub-skill', 'custom']) })),
      availableProviders: () => this.some(2, () => ({ id: 'openai', name: this.words(1), models: this.some(3, () => ({ id: 'm-1', name: this.words(1), ...this.opt(0.6, { abilities: () => this.opt(0.5, Object.fromEntries(['audio', 'files', 'functionCall', 'reasoning', 'video', 'vision'].map((key) => [key, () => this.chance(0.7)]))), description: () => this.words(2) }) })) })),
      currentAgent: () => ({ id: 'agt_main', ...this.opt(0.6, { name: () => this.blankish(), title: () => this.blankish() }) }),
      mentionedAgents: () => this.some(2, () => ({ id: this.pick(AGENTS), name: this.words(2) })),
    });

  builder = (): Any =>
    this.opt(0.7, {
      config: () => this.opt(0.5, { chatConfig: () => this.opt(0.6, { enableHistoryCount: () => true, enableCompressHistory: () => true, historyCount: () => 5, enableReasoning: () => false, other: () => 1, enableStreaming: () => null, speakingStyle: this.style }), model: () => 'm', provider: () => 'p', openingMessage: () => this.words(2), openingQuestions: () => this.some(2, () => this.words(2)), params: () => ({ temperature: 0.7, stop: ['a'], none: null, x: { y: 1 } }), plugins: () => ['a', 'b'],
        systemRole: () => (this.chance(0.2) ? 'é'.repeat(10_001) : this.words(4)) }),
      meta: () => this.opt(0.6, { avatar: () => '😀', backgroundColor: () => '#fff', description: () => this.words(2), name: () => this.blankish(), tags: () => this.some(2, () => this.words(1)), title: () => this.blankish() }),
      officialTools: this.official,
    });
  groupBuilder = (): Any =>
    this.opt(0.6, {
      config: () => this.opt(0.5, { enableSupervisor: () => this.chance(0.5), openingMessage: () => this.words(2), openingQuestions: () => this.some(2, () => this.words(2)), scene: () => 'productive', systemPrompt: () => (this.chance(0.3) ? 'g'.repeat(501) : this.words(3)) }),
      groupId: () => 'grp_1', groupTitle: () => this.words(2), members: () => this.some(3, () => ({ id: this.pick(AGENTS), title: this.words(1), ...this.opt(0.5, { description: () => this.words(2), isSupervisor: () => true }) })), officialTools: this.official,
      supervisorConfig: () => this.opt(0.6, { model: () => 'm', plugins: () => ['a'], provider: () => 'p' }),
    });

  plan = (): Any => ({
    enabled: this.chance(0.9), injectTodos: this.chance(0.8),
    ...this.opt(0.7, {
      plan: () => ({ completed: this.chance(0.2), createdAt: this.date(), description: this.pick([this.words(3), '']), goal: this.words(3), id: 'plan_1', updatedAt: this.date(), ...this.opt(0.5, { context: () => this.words(3) }) }),
      todos: () => ({ items: this.some(4, () => ({ status: this.pick(['todo', 'processing', 'completed']), text: this.words(3) })), updatedAt: this.date() }),
    }),
  });

  revokedReads = (): Any[] => this.some(3, (i) => ({ ...((i > 0 || this.chance(0.4)) && { agentId: this.pick(AGENTS) }), documentIds: this.some(2, () => this.pick([...DOCS, ...FILE_IDS])), ...this.opt(0.4, { agentDocumentReadIds: () => [this.pick(DOCS)], unverifiedIds: () => [this.pick([...DOCS, ...FILE_IDS])] }) }));

  changesFor = (messages: Any[], make: () => unknown) => {
    const users = messages.filter((message) => message.role === 'user' && message.id);
    return Object.fromEntries(users.filter(() => this.chance(0.4)).map((message) => [message.id, make()]));
  };
  skillChange = () => this.some(4, () => { const { activated, content, description, ...skill } = this.skill(); return { ...skill, ...(this.chance(0.8) && { description }), kind: this.pick(['added', 'removed', 'updated']) }; });
  documentChange = () => (this.chance(0.15) ? Array.from({ length: 49 + this.int(12) }, (_, i) => ({ ...this.oneChange(), ...(this.chance(0.9) && { id: `d${i}` }) })) : this.some(3, this.oneChange));
  oneChange = (): Any => ({ id: this.pick(DOCS), kind: this.pick(['created', 'deleted', 'edited']), title: this.words(2), ...this.opt(0.6, { contentCharCount: () => this.int(20_000), folderTitle: () => 'Folder', updatedAt: () => this.date() }) });
  /** More documents than one request lists, some of them in folders. */
  library = (): Any[] => [
    ...Array.from({ length: 90 + this.int(20) }, (_, i) => ({ ...this.document(), id: `d${i}`, loadPosition: undefined, loadRules: undefined, policyLoad: 'progressive' })),
    ...Array.from({ length: 2 * (45 + this.int(10)) }, (_, i) => ({ filename: 'run.md', folderTitle: 'Runs', id: `r${i}`, parentId: `d${i >> 1}`, parentKind: this.pick(['document', 'document', 'folder']), updatedAt: this.date(this.int(9e9)) })),
  ];

  /** What a run knows about its model, and the agent's settings for it. */
  modelRequest = (): [Any, Any] => {
    const model = this.pick(['gpt-5.5', 'claude-opus-4-8', 'deepseek-v4-pro', 'deepseek/deepseek-flash', 'DeepSeek-Reasoner', 'kimi-k2.7-code', 'kimi-k2-code', 'moonshotai/kimi-k3', 'kimi-k2.6-code-x', 'gemini-3.5-flash', 'claude-fable-5-2', 'anthropic/claude-sonnet-5.6', 'claude-sonnet-5', 'claude-sonnet-5-6', 'aws-claude-opus-5-5', 'claude-haiku-5-5', 'gemini-3.1-flash-image', 'google/gemini-3-pro-image-preview']);
    const provider = this.pick(['openai', 'lobehub', 'moonshot', 'deepseek', 'meta', 'anthropic', 'my-provider']);
    const params = ['enableReasoning', 'reasoningBudgetToken', 'reasoningBudgetToken32k', 'reasoningBudgetToken80k', 'enableAdaptiveThinking', 'disableContextCaching', 'preserveThinking', 'textVerbosity', 'thinking', 'thinkingBudget', 'reasoningMode', 'urlContext', 'imageAspectRatio', 'imageAspectRatio2', 'imageResolution', 'imageResolution2'];
    const extend = () => this.pick<unknown>([[], null, params.filter(() => this.chance(0.3)), params.filter(() => this.chance(0.15)), ['preserveThinking']]);
    const effort = () => this.pick<unknown>([null, { levels: ['low', 'medium', 'high'] }, { controlsThinking: true, levels: ['none', 'low', 'high', 'max'], ...this.opt(0.5, { default: () => this.pick(['none', 'high', 'xhigh']) }) }, { controlsThinking: true, default: 'high', levels: ['high', 'max'] }, { levels: [] }, ...SAVED_EFFORTS]);
    const abilities = () => this.pick<unknown>([{}, null, this.opt(0.5, { audio: () => this.chance(0.5), functionCall: () => this.chance(0.5), reasoning: () => this.chance(0.8), video: () => this.chance(0.5), vision: () => this.chance(0.7) })]);
    const card = (): Any => ({ id: this.pick([model, model, 'other']), providerId: this.pick([provider, provider, 'openai', 'azure']), ...this.opt(0.5, { abilities, deploymentName: () => this.pick([model, null]), displayName: () => this.pick(['Name', null]), extendParams: extend, imageResolutions: () => this.pick([[], ['1K', '8K'], null]), knowledgeCutoff: () => this.pick(['2026-01', null]), reasoningEffort: effort }) });
    const picks = () => this.opt(0.4, { preserveThinking: () => this.chance(0.5), reasoningEffort: () => this.pick(['none', 'no_think', 'low', 'high', 'max', 'xhigh', null]), reasoningMode: () => this.pick(['pro', 'standard']) });
    const chatConfig = () => this.opt(0.5, {
      disableContextCaching: () => this.chance(0.5), enableAdaptiveThinking: () => this.pick([true, false, null]), enableAgentMode: () => this.chance(0.5), enableReasoning: () => this.pick([true, true, false, null]), enableStreaming: () => this.chance(0.5), historyCount: () => this.pick([0, 5, null]),
      imageAspectRatio: () => '16:9', imageAspectRatio2: () => '4:1', imageResolution: () => this.pick(['1K', '4K', '8K']), imageResolution2: () => '512px', reasoningBudgetToken: () => this.pick([0, 2048]), reasoningBudgetToken32k: () => 4096, reasoningBudgetToken80k: () => this.pick([0, 8192]),
      textVerbosity: () => 'low', thinking: () => this.pick(['enabled', 'disabled', 'auto']), thinkingBudget: () => this.pick([0, 512, null]), toolMode: () => this.pick(['chat', 'agent', 'custom']), urlContext: () => this.chance(0.7), ...Object.fromEntries(Object.entries(picks()).map(([key, value]) => [key, () => value])),
    });
    const media = this.chance(0.4) ? abilities() : undefined;
    return [
      { agent: this.opt(0.7, { chatConfig: () => this.pick([chatConfig(), chatConfig(), null]), preserveThinkingOverride: () => this.pick([true, false, null, undefined]), subAgentChatConfigOverride: () => this.pick([picks(), null, null]) }), model, provider, ...this.opt(0.4, { searchDecision: () => this.opt(0.8, { enabledSearch: () => this.chance(0.7), useModelSearch: () => this.chance(0.7) }) }), ...(media ? { mediaCapabilities: media } : {}) },
      { cards: this.some(3, card), model, provider, ...this.opt(0.6, { reasoningConfig: () => ({ ...picks(), ...this.opt(0.4, { dropMismatchedThinking: () => this.pick([true, false, false, null]) }) }), userModelRow: () => this.opt(0.4, { abilities, displayName: () => this.pick(['Mine', null, '']), extendParams: extend, reasoningEffort: effort }) }) },
    ];
  };

  /** A Channel run some minutes after it started, with what it posted since. */
  silence = (): Any => {
    const start = Date.UTC(2026, 11, 27, 10);
    const at = (minutes: number): Any => this.pick([start + minutes * 60_000, new Date(start + minutes * 60_000).toISOString()]);
    const within = () => this.int(24) + this.pick([0, 0, 0.5, -0.0001]);
    const post = () => ({
      apiName: this.pick(['postMessage', 'postMessage', 'postMessage', 'askUser']),
      arguments: this.pick(['{"content":"a","progress":"update"}', '{"content":"a","progress":"update"}', '{"progress":"start"}', '{"content":"a"}', '{"progress":""}', 'null', '{"progress"', undefined]),
      identifier: this.pick(['lobe-channel', 'lobe-channel', 'lobe-channel', 'files']),
    });
    const row = () => ({ role: 'tool', plugin: this.pick([post(), post(), post(), null]), ...this.opt(0.9, { createdAt: () => at(within()) }) });
    const group = () => ({ role: 'assistantGroup', children: this.some(2, () => ({ ...this.opt(0.8, { createdAt: () => at(within()) }), tools: this.some(2, () => ({ ...post(), result: this.pick([null, {}, { createdAt: at(within()) }, { createdAt: at(within()) }]) })) })) });
    const properties = this.pick([{ progress: { type: 'string' } }, { progress: { type: 'string' } }, { progress: { type: 'string' } }, { content: {} }]);
    return {
      manifest: this.pick([...Array.from({ length: 8 }, () => ({ api: [{ name: 'askUser' }, { name: 'postMessage', parameters: { properties } }] })), { api: [] }, { api: [{ name: 'postMessage', parameters: {} }] }, null]) ?? undefined,
      messages: this.some(3, () => this.pick([row, row, group, () => ({ role: 'user', content: 'go on' })])()),
      now: start + within() * 60_000,
      startedAt: this.pick([...Array.from({ length: 10 }, () => new Date(start).toISOString()), undefined, 'soon']),
    };
  };

  /** The optional parts of the input, each made anew when a step changes it. */
  parts = (): Record<string, () => unknown> => ({
    additionalContexts: () => this.some(4, this.fragment),
    agentAccountContext: () => ({ accounts: this.some(2, () => ({ capabilities: this.opt(0.5, { login: () => true, receive: () => true, send: () => true, sign: () => false }), identifier: 'a@example.com', kind: 'email', provider: 'mail', ...this.opt(0.5, { displayName: () => this.words(1) }) })), inbox: { unreadCount: this.pick([0, 0, 2]) }, toolAvailable: this.chance(0.5) }),
    agentBuilderContext: this.builder,
    agentDocuments: () => (this.chance(0.06) ? this.library() : this.chance(0.3) ? this.some(14, () => { const { loadPosition, loadRules, policyLoad, ...rest } = this.document(); return { ...rest, ...(this.chance(0.7) && { parentId: this.pick(['fld_1', 'fld_2', 'fld_4']), folderTitle: this.pick(['Runs', 'W'.repeat(80)]), parentKind: this.pick(['document', 'folder', undefined]) }) }; }, 4) : this.some(6, this.document)),
    agentGroup: this.group,
    agentIdentity: () => this.opt(0.7, { name: this.blankish, speakingStyle: this.style, title: this.blankish }),
    agentManagementContext: this.management,
    attachmentPreviewFileIds: () => this.some(2, () => this.pick(FILE_IDS)),
    botPlatformContext: this.bot,
    connectorOwnershipNote: () => this.blankish(),
    discordContext: () => this.opt(0.6, { channel: () => ({ id: 'c1', ...this.opt(0.5, { name: () => this.words(1), topic: () => this.words(2), type: () => 0 }) }), guild: () => ({ id: 'g1', ...this.opt(0.5, { name: () => this.words(1) }) }), thread: () => ({ id: 't1', name: 'th' }) }),
    documentReferences: this.documentReferences,
    evalContext: () => this.opt(0.6, { envPrompt: this.blankish, sessionDate: () => this.pick(['2024-05-06', '2024-05-06T23:30:00Z', '2023/05/08 (Mon) 02:41', '2024-02-30T99:00']), timezone: () => this.pick([...ZONES, 'Mars/Base']) }),
    expertise: () => ({ contentHash: 'h1', domains: this.some(2, () => ({ id: 'd', lessonIds: this.some(2, () => 'l') })), renderedContext: this.blankish() }),
    groupAgentBuilderContext: this.groupBuilder,
    initialContext: this.initialContext,
    inputTemplate: () => this.pick(['{{text}}', 'Q: {{ text }} {{text}}', 'fixed', '$& {{text}}', '']),
    knowledge: () => this.opt(0.8, { fileContents: () => this.some(2, () => this.chance(0.05) ? { error: 'gone', fileId: 'file_1', filename: 'x' } : ({ content: this.chance(0.15) ? this.longText() : this.words(5), fileId: this.pick(FILE_IDS), filename: this.words(1), ...this.opt(0.2, { originalChars: () => 900_000 }) })), knowledgeBases: () => this.some(2, () => ({ id: this.pick(['kb_1', 'kb_2']), name: this.words(1), ...this.opt(0.1, { description: () => this.words(2) }) })) }),
    modelDisplayName: this.blankish,
    modelKnowledgeCutoff: () => this.pick(['2026-01', ' ']),
    planTodo: this.plan,
    projectInstructions: () => this.some(2, () => ({ content: this.words(4), source: 'AGENTS.md', ...this.opt(0.5, { path: () => '/w/AGENTS.md' }) })),
    revokedDocumentReads: this.revokedReads,
    skillsConfig: () => ({ enabledSkills: this.chance(0.08) ? this.manySkills() : this.some(4, this.skill) }),
    systemRole: () => this.words(8),
    toolDiscoveryConfig: () => ({ availableTools: this.some(4, () => ({ description: this.words(3), identifier: this.pick(TOOLS)[0], name: this.words(1) })) }),
    toolsConfig: this.tools,
    topicReferences: this.topicReferences,
    userMemory: () => ({ fetchedAt: 1, ...(this.chance(0.9) && { memories: this.memories() }) }),
    userTimezone: () => this.pick([...ZONES, '']),
    workspaceContext: () => this.opt(0.8, { appUrl: () => this.pick(['https://app.example.com/', ' https://x.dev//']), workspace: () => ({ slug: this.pick(['acme & co', '', 'team']) }) }),
  });

  input = (rich: number): Any => {
    const [provider, model] = this.pick(MODELS);
    const input: Any = {
      model, provider, ...this.opt(rich, this.parts()),
      ...this.opt(0.8, { additionalVariables: () => ({ ...this.opt(0.7, { hostname: () => 'mac', workingDirectory: () => '/w', username: this.blankish, nested: () => '{{locale}} & {{date}}', language: () => 'zh-CN', locale: () => 'zh-CN' }), odd: this.pick([null, 5, true]) }), capabilities: () => this.opt(0.8, { isCanUseAudio: () => this.chance(0.5), isCanUseFC: () => this.chance(0.9), isCanUseVideo: () => this.chance(0.5), isCanUseVision: () => this.chance(0.7) }) }),
      ...this.opt(0.12, { enableAgentMode: () => this.chance(0.4), enableStaleToolResultTrim: () => this.chance(0.3), forceFinish: () => this.chance(0.7), inlineVisuals: () => this.chance(0.6), enableHistoryCount: () => this.chance(0.8), ...(this.chance(0.5) && { enableHistoryCount: () => true }) }),
      ...this.opt(0.4, { enableExpertise: () => this.chance(0.8), historyCount: () => this.pick([0, 1, 2, 4, 9]) }),
      ...(this.chance(0.05) && { runtimePrompt: this.pick(['none', 'default']) }),
    };
    return input;
  };
}

export const DOCS = ['doc_1', 'doc_2', 'docs_3c', '0f8fad5b-d9cb-469f-a165-70867728950e'];
/** What tools call a document, with the ids of its bindings. */
export const HELD: Record<string, string[]> = {
  '6ba7b810-9dad-11d1-80b4-00c04fd430c8': ['doc_1'], 'docs_two': ['doc_2', 'doc_other'], [DOCS[3]]: [DOCS[3]], 'file_2': [], 'docs_3c': ['docs_3c'], 'docs_Case': ['doc_other'],
};
export const FILE_IDS = ['file_1', 'file_2', 'file_3'];
export const TOPICS = ['tpc_1', 'tpc_2'];
export const SKILL_TEXT = '# Alpha\nUse {{date}} and $& carefully.';
