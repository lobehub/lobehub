import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

/** Everything else with these prefixes was once a variable of the Go engine. */
const ALLOWED = new Set([
  // A variable of the engine in TypeScript, which deployments may have set.
  'AGENT_LOOP_LOG_SAMPLE_RATE',
  // Constants in the code.
  'AGENT_LOOP_OBSERVATION_KEY',
  'AGENT_LOOP_OBSERVERS_KEY',
  'LOOP_DELAY',
  'LOOP_HOST_OBSERVER',
  'LOOP_INTERVAL',
  'LOOP_REFUSAL_CODES',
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
    `prefix := "${variable('S3_')}"`,
    ['urn:lobehub', 'loop:gateway'].join(':'),
    ['loop', 'gateway', 'browser'].join('-'),
  ];
  assert.deepEqual(findOldNames(old), old);
  assert.deepEqual(
    findOldNames([
      'EVENT_LOOP_LAG_MS',
      'const LOOP_TIMEOUT = 1',
      'process.env.AGENT_LOOP_LOG_SAMPLE_RATE',
      "headers.get('loop-gateway')",
    ]),
    [],
  );
});

it('has no old name of the Go engine in code or documents', () => {
  assert.deepEqual(findOldNames(grep('LOOP_[A-Z]|urn:lobehub:(loop)|loop-gateway-[a-z]')), []);
});

it('gives no variable of the previous engine a second meaning', () => {
  assert.deepEqual(
    grep(`(${PREVIOUS_ENGINE.join('|')})([^A-Z_]|$)`, 'go', 'apps/server/src/modules/AgentLoop'),
    [],
  );
});
