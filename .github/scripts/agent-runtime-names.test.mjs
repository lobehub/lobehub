import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

/** Everything else with these prefixes was once a variable of the Go engine. */
const ALLOWED = new Set([
  // Constants in the code.
  'AGENT_LOOP_OBSERVATION_KEY',
  'AGENT_LOOP_OBSERVERS_KEY',
  'LOOP_DELAY',
  'LOOP_INTERVAL',
  'LOOP_STORAGE_KEY',
  'LOOP_TIMEOUT',
]);

/** Variables of the engine in TypeScript. They mean nothing to the Go engine. */
const PREVIOUS_ENGINE = [
  'AGENT_RUNTIME_BASE_URL',
  'AGENT_RUNTIME_MODE',
  'AGENT_RUNTIME_QSTASH_RETRIES',
  'AGENT_RUNTIME_SLIM_STATE',
  'AGENT_RUNTIME_STATE_PARTS',
];

const OLD_NAME = /\b(?:AGENT_)?LOOP_[A-Z][A-Z\d_]*|urn:lobehub:(?:loop)\b|loop-gateway-[a-z]+/g;

/**
 * The Go engine was once called `loop`. Its service is now `agentruntime` or
 * `goAgentRuntime`, and one of its runs is a turn. These names are about
 * something else: event loops, the loop of a goal, and the engine in TypeScript.
 */
const OTHER_LOOP =
  /loopback|(?:event|run|goal|frame|tool)loop|AgentLoop(?:IO|LogSampleRate|Metrics|Obser|Options|Result|Step|StopReason)|^loop(?:BlockedMs|Icon)$/i;
const RENAMED_WORD = /(?<![a-zA-Z])loop[A-Z]\w*|\w*Loop[A-Z]\w*/g;
/** The protocol, the paths and the event of the engine. */
const RENAMED_PLACE =
  /\bloopv1|lobehub[./]loop\b|\/loop\/v\d|\bapi\/loop\b|\bloop_view\b|\bloop\.(?:command|compact|context|signal|trace)\./;
/** A field of this name. Only looked for where the engine is. */
const RENAMED_FIELD = /["'`]loop["'`]|[\w)\]]\??\.loop\b(?!\()|(?<![\w-])loop\??: /;
const ENGINE = [
  'go',
  'proto',
  'packages/proto',
  'apps/server/src/modules/GoAgentRuntime',
  'apps/server/src/services/goAgentRuntime',
  'packages/types/src/agentRuntime.ts',
];

const findLoopNames = (lines) =>
  lines.filter(
    (line) =>
      RENAMED_PLACE.test(line) ||
      [...line.matchAll(RENAMED_WORD)].some(([name]) => !OTHER_LOOP.test(name)),
  );

/** The lines with one of these, as `file:line:text`. */
const grep = (pattern, ...paths) => {
  const args = ['grep', '--untracked', '-nIE', pattern, '--', ...paths];
  const { status, stderr, stdout } = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  assert.ok(status === 0 || status === 1, stderr);
  return stdout.split('\n').filter(Boolean);
};

const findOldNames = (lines) =>
  lines.filter((line) => [...line.matchAll(OLD_NAME)].some(([name]) => !ALLOWED.has(name)));

it('tells an old name from the allowed ones', () => {
  const variable = (name) => `LOOP_${name}`;
  const old = [
    `# ${variable('WORKER_URL')}=http://127.0.0.1:8080`,
    `os.Getenv("AGENT_${variable('CONCURRENCY')}")`,
    `process.env.AGENT_${variable('LOG_SAMPLE_RATE')}`,
    `prefix := "${variable('S3_')}"`,
    ['urn:lobehub', 'loop:gateway'].join(':'),
    ['loop', 'gateway', 'browser'].join('-'),
  ];
  assert.deepEqual(findOldNames(old), old);
  assert.deepEqual(
    findOldNames(['EVENT_LOOP_LAG_MS', 'const LOOP_TIMEOUT = 1', "headers.get('loop-gateway')"]),
    [],
  );
});

it('has no old name of the Go engine in code or documents', () => {
  assert.deepEqual(findOldNames(grep('LOOP_[A-Z]|urn:lobehub:(loop)|loop-gateway-[a-z]')), []);
});

it('gives no variable of the previous engine a second meaning', () => {
  assert.deepEqual(
    grep(
      `(${PREVIOUS_ENGINE.join('|')})([^A-Z_]|$)`,
      'go',
      'apps/server/src/modules/GoAgentRuntime',
    ),
    [],
  );
});

it('tells the old name of the Go engine from other loops', () => {
  const name = (...parts) => parts.join('');
  const old = [
    `import { ${name('Loop', 'Client')} } from './client';`,
    `const { ${name('loop', 'Action')} } = metadata;`,
    `${name('use', 'Loop', 'Binding')}(operationId)`,
    `${name('agent', 'Loop', 'Log')}.error('failed')`,
    `${name('loop', 'v1')} "github.com/lobehub/lobehub/go/gen/${name('lobehub/', 'loop')}/v1"`,
    `package ${name('lobehub.', 'loop')}.v1;`,
    `app.route('${name('/api', '/loop', '/v1')}')`,
    `t('${name('loop.', 'context.')}title')`,
  ];
  assert.deepEqual(findLoopNames(old), old);
  assert.deepEqual(
    findLoopNames([
      'createEventLoopStalls()',
      'isLoopbackHost(host)',
      'loadGoalLoopGraph()',
      'installAgentLoopMetrics()',
      'go s.reapLoop()',
      'for b.Loop() {',
      'the loop of the scheduler',
    ]),
    [],
  );
});

it('does not call the Go engine by its old name', () => {
  const others = [
    ':!.github/scripts/agent-runtime-names.test.mjs',
    ':!pnpm-lock.yaml',
    // Until its exception for the pull request that renamed the protocol is gone.
    ':!.github/workflows/go.yml',
    // Apple's run loops.
    ':!*.mm',
    ':!*.swift',
  ];
  const names = grep('[lL]oop[A-Z]|loopv1|loop/|loop_view|[./]loop|loop[.]', ...others);
  assert.deepEqual(findLoopNames(names), []);
  assert.deepEqual(
    grep('loop', ...ENGINE).filter((line) => RENAMED_FIELD.test(line.replace(/^[^:]+:\d+:/, ''))),
    [],
  );
});

it('has no file with the old name of the Go engine', () => {
  const { status, stdout } = spawnSync('git', ['ls-files', '-co', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  assert.equal(status, 0);
  const old = stdout
    .split('\n')
    .filter(
      (file) => RENAMED_PLACE.test(file) || /^(?:go|proto)\/.*(?<![a-z])loop(?![a-z])/i.test(file),
    )
    .concat(findLoopNames(stdout.split('\n').filter((file) => !/agentLoop/.test(file))));
  assert.deepEqual(old, []);
});
