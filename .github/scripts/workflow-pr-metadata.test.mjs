/**
 * PR branch names can contain quotes and shell characters (`"`, `'`, `$( )`,
 * backticks, `;`). These tests render the shipped workflow steps the way
 * GitHub does (`${{ }}` is substituted into the text before the step runs) and
 * then run them, so a step that pastes PR metadata into its script text fails
 * here instead of in CI.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { parse } from 'yaml';

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

const load = async (file) =>
  parse(await readFile(new URL(`../workflows/${file}`, import.meta.url), 'utf8'));

const findStep = (workflow, name) => {
  for (const job of Object.values(workflow.jobs)) {
    const step = job.steps?.find((candidate) => candidate.name === name);
    if (step) return step;
  }
  assert.fail(`step "${name}" exists`);
};

/** Substitute `${{ a.b.c }}` the way the runner does: as raw text. */
const render = (text, context) =>
  String(text).replaceAll(/\$\{\{\s*(.+?)\s*\}\}/g, (_, expression) => {
    assert.match(expression, /^[\w.-]+$/, `test context cannot evaluate \${{ ${expression} }}`);
    const value = expression.split('.').reduce((node, key) => node?.[key], context);
    assert.notEqual(value, undefined, `test context has a value for ${expression}`);
    return String(value);
  });

const renderEnv = (env, context) =>
  Object.fromEntries(
    Object.entries(env ?? {}).map(([key, value]) => [key, render(value, context)]),
  );

const exists = (file) =>
  stat(file).then(
    () => true,
    () => false,
  );

// Valid git branch names (no spaces, `~`, `^`, `:`, `?`, `*`, `[`, `\`).
const hostileRefs = [
  `fix/"quoted'branch`,
  'fix/$(touch${IFS}injected)',
  'fix/`touch${IFS}injected`',
  'fix/x;touch${IFS}injected;#',
  `fix/"+require("fs").writeFileSync("injected","")+"`,
];

const prContext = ({ headRepo, ref, token }) => ({
  github: {
    event: {
      pull_request: {
        head: {
          label: `${headRepo.split('/')[0]}:${ref}`,
          ref,
          repo: { full_name: headRepo },
          sha: '0123456789abcdef0123456789abcdef01234567',
        },
        number: 4242,
      },
    },
    event_name: 'pull_request',
    head_ref: ref,
    repository: 'lobehub/lobehub',
  },
  secrets: { CODECOV_TOKEN: token },
});

const runCodecovUpload = async (t, context) => {
  const step = findStep(await load('test.yml'), 'Upload coverage to Codecov');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codecov-upload-'));
  t.after(() => rm(dir, { force: true, recursive: true }));

  const bin = path.join(dir, 'bin');
  const work = path.join(dir, 'work');
  const log = path.join(dir, 'codecov-args');
  await mkdir(bin);
  await mkdir(path.join(work, 'packages/demo/coverage'), { recursive: true });
  await writeFile(path.join(work, 'packages/demo/coverage/lcov.info'), '');

  // `curl -Os .../codecov` drops a stub that records its argv, one per line.
  const codecovStub = `#!/usr/bin/env bash\nprintf '%s\\n' "$@" >> "$CODECOV_ARGS_LOG"\n`;
  await writeFile(
    path.join(bin, 'curl'),
    `#!/usr/bin/env bash\ncat > codecov <<'STUB'\n${codecovStub}STUB\n`,
  );
  await chmod(path.join(bin, 'curl'), 0o755);

  const script = path.join(dir, 'step.sh');
  await writeFile(script, render(step.run, context));

  let failure;
  try {
    await exec('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], {
      cwd: work,
      env: {
        ...renderEnv(step.env, context),
        CODECOV_ARGS_LOG: log,
        HOME: dir,
        PATH: `${bin}:${process.env.PATH}`,
      },
    });
  } catch (error) {
    failure = error;
  }

  return {
    args: (await exists(log)) ? (await readFile(log, 'utf8')).split('\n').slice(0, -1) : [],
    failure,
    injected:
      (await exists(path.join(work, 'injected'))) || (await exists(path.join(dir, 'injected'))),
  };
};

const valueAfter = (args, flag) => {
  const index = args.indexOf(flag);
  assert.notEqual(index, -1, `codecov receives ${flag}`);
  return args[index + 1];
};

for (const ref of hostileRefs) {
  test(`Codecov upload passes fork PR label ${JSON.stringify(ref)} as one argument`, async (t) => {
    const context = prContext({ headRepo: 'someone/lobehub', ref, token: '' });
    const { args, failure, injected } = await runCodecovUpload(t, context);

    assert.equal(failure, undefined, failure?.stderr);
    assert.equal(injected, false, 'branch name was not run as a command');
    assert.equal(valueAfter(args, '--branch'), `someone:${ref}`);
    assert.equal(valueAfter(args, '--pr'), '4242');
    assert.equal(args.includes('-t'), false, 'no token flag without a token');
  });

  test(`Codecov upload passes same-repo PR ref ${JSON.stringify(ref)} as one argument`, async (t) => {
    const context = prContext({ headRepo: 'lobehub/lobehub', ref, token: 'token-value' });
    const { args, failure, injected } = await runCodecovUpload(t, context);

    assert.equal(failure, undefined, failure?.stderr);
    assert.equal(injected, false, 'branch name was not run as a command');
    assert.equal(valueAfter(args, '--branch'), ref);
    assert.equal(valueAfter(args, '-t'), 'token-value');
  });
}

const runReleaseBody = async (t, context) => {
  const step = findStep(await load('pr-build-desktop.yml'), 'Generate PR Release Body');
  assert.equal(step.uses, 'actions/github-script@v8');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pr-release-body-'));
  t.after(() => rm(dir, { force: true, recursive: true }));

  // github-script runs the input as the body of an async function.
  const runner = path.join(dir, 'runner.cjs');
  await writeFile(
    runner,
    [
      `const { readFileSync } = require('node:fs');`,
      `const script = readFileSync(process.argv[2], 'utf8');`,
      `const AsyncFunction = (async () => {}).constructor;`,
      `new AsyncFunction('require', script)(require).then((result) => process.stdout.write(String(result)));`,
    ].join('\n'),
  );
  const script = path.join(dir, 'script.js');
  await writeFile(script, render(step.with.script, context));

  let failure;
  let stdout = '';
  try {
    ({ stdout } = await exec(process.execPath, [runner, script], {
      cwd: dir,
      env: { ...process.env, ...renderEnv(step.env, context) },
    }));
  } catch (error) {
    failure = error;
  }

  return { body: stdout, failure, injected: await exists(path.join(dir, 'injected')) };
};

for (const ref of hostileRefs) {
  test(`desktop PR release body handles branch ${JSON.stringify(ref)}`, async (t) => {
    const context = {
      ...prContext({ headRepo: 'lobehub/lobehub', ref, token: '' }),
      needs: { version: { outputs: { version: '1.2.3-pr.4242' } } },
    };
    context.github.workspace = repoRoot;
    const { body, failure, injected } = await runReleaseBody(t, context);

    assert.equal(failure, undefined, failure?.stderr);
    assert.equal(injected, false, 'branch name was not run as code');
    assert.match(body, /\*\*Version\*\*: `1\.2\.3-pr\.4242`/);
    assert.match(body, /\[#4242\]\(https:\/\/github\.com\/lobehub\/lobehub\/pull\/4242\)/);
  });
}
