import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { preflightFixture, preflightRunId } from './desktopReleasePreflight.testUtils.mjs';
import {
  fixtureCloud,
  fixtureNextCloud,
  fixtureSources,
  startGithubFixture,
} from './desktopReleaseTestUtils.mjs';

const exec = promisify(execFile);
const repository = fileURLToPath(new URL('../..', import.meta.url));
const workflow = await readFile(
  new URL('../workflows/release-desktop-stable.yml', import.meta.url),
  'utf8',
);
const setup = await readFile(
  new URL('../actions/desktop-build-setup/action.yml', import.meta.url),
  'utf8',
);
const requestWorkflow = await readFile(
  new URL('../workflows/desktop-release-request.yml', import.meta.url),
  'utf8',
);

function shippedStep(source, name) {
  const section = source.split(`- name: ${name}\n`)[1]?.split(/\n *- (?:name:|uses:)/)[0];
  const inline = section?.match(/^ +run: ([^|\n].*)$/m);
  if (inline) return inline[1];
  const block = section?.match(/^( +)run: \|\n/m);
  assert.ok(block, `shipped run step ${name} exists`);
  const indent = block[1].length + 2;
  const lines = [];
  for (const line of section.slice(block.index + block[0].length).split('\n')) {
    if (line.trim() && !line.startsWith(' '.repeat(indent))) break;
    lines.push(line.slice(indent));
  }
  return lines.join('\n').trimEnd();
}

test('release approval waits for type checking and every build platform', async () => {
  const gate = shippedStep(requestWorkflow, 'Require all preflight stages');
  const env = { ...process.env, TYPECHECK_RESULT: 'success', BUILD_RESULT: 'success' };
  await exec('bash', ['-c', gate], { env });
  for (const field of ['TYPECHECK_RESULT', 'BUILD_RESULT']) {
    for (const result of ['failure', 'cancelled', 'skipped']) {
      await assert.rejects(exec('bash', ['-c', gate], { env: { ...env, [field]: result } }));
    }
  }
});

test('the shipped preflight builds the selected version and packages it without publishing', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'desktop-preflight-build-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'commands.jsonl');
  await mkdir(bin);
  await mkdir(path.join(root, 'apps/desktop'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '2.3.7' }));
  for (const command of ['npm', 'pnpm']) {
    await writeFile(
      path.join(bin, command),
      `#!/usr/bin/env node\nrequire('node:fs').appendFileSync(process.env.COMMAND_LOG, JSON.stringify({ command: '${command}', args: process.argv.slice(2), cwd: process.cwd() }) + '\\n');\n`,
      { mode: 0o755 },
    );
  }
  const build = shippedStep(requestWorkflow, 'Build selected Desktop sources');
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    COMMAND_LOG: log,
    EXPECTED_PLATFORM: `${process.platform}-${process.arch}`,
  };
  await assert.rejects(
    exec('bash', ['-c', build], {
      cwd: root,
      env: { ...env, EXPECTED_PLATFORM: 'wrong-architecture' },
    }),
  );
  await assert.rejects(readFile(log), { code: 'ENOENT' });
  await exec('bash', ['-c', build], { cwd: root, env });
  const commands = (await readFile(log, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    commands.map(({ command, args }) => [command, ...args]),
    [
      ['npm', 'run', 'workflow:set-desktop-version', '2.3.7', 'stable'],
      ['npm', 'run', 'desktop:build:main'],
      [
        'pnpm',
        'exec',
        'electron-builder',
        '--dir',
        '--config',
        'electron-builder.mjs',
        '--publish',
        'never',
      ],
    ],
  );
  assert.equal(commands[2].cwd, await realpath(path.join(root, 'apps/desktop')));
});

test('the final release PR gate rejects failed preflight and accepts a verified cached pair', async () => {
  const gate = shippedStep(requestWorkflow, 'Require successful source validation');
  for (const selectResult of ['failure', 'cancelled']) {
    await assert.rejects(
      exec('bash', ['-c', gate], {
        env: {
          ...process.env,
          SELECT_RESULT: selectResult,
          PREFLIGHT_REQUIRED: 'false',
          PREFLIGHT_RESULT: 'skipped',
        },
      }),
    );
  }
  for (const preflightResult of ['failure', 'cancelled', 'skipped']) {
    await assert.rejects(
      exec('bash', ['-c', gate], {
        env: {
          ...process.env,
          SELECT_RESULT: 'success',
          PREFLIGHT_REQUIRED: 'true',
          PREFLIGHT_RESULT: preflightResult,
        },
      }),
    );
  }
  await exec('bash', ['-c', gate], {
    env: {
      ...process.env,
      SELECT_RESULT: 'success',
      PREFLIGHT_REQUIRED: 'false',
      PREFLIGHT_RESULT: 'skipped',
    },
  });
});

test('the shipped PR commands select a Cloud pair and lock the successful workflow job', async (t) => {
  const { github, pr, job, store } = await preflightFixture(t);
  const root = await mkdtemp(path.join(os.tmpdir(), 'desktop-preflight-workflow-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const eventPath = path.join(root, 'event.json');
  await writeFile(eventPath, JSON.stringify({ pull_request: pr }));
  const env = {
    ...process.env,
    GITHUB_REPOSITORY: 'example/lobehub',
    GITHUB_API_URL: github.apiUrl,
    GH_TOKEN: 'oss-test-token',
    CLOUD_REPOSITORY: 'example/cloud',
    CLOUD_TOKEN: 'cloud-test-token',
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_RUN_ID: preflightRunId,
    GITHUB_OUTPUT: path.join(root, 'output'),
  };
  const selected = JSON.parse(
    (
      await exec('bash', ['-c', shippedStep(requestWorkflow, 'Select PR sources')], {
        cwd: repository,
        env,
      })
    ).stdout,
  );
  job.name = requestWorkflow.match(/^ {2}preflight:\n {4}name: (.+)$/m)?.[1];
  await exec('bash', ['-c', shippedStep(requestWorkflow, 'Record PR preflight')], {
    cwd: repository,
    env: {
      ...env,
      CLOUD_REF: selected.cloud_sha,
      PREFLIGHT_HEAD_SHA: selected.head_sha,
      PREFLIGHT_BASE_SHA: selected.base_sha,
      PREFLIGHT_TREE_SHA: selected.tree_sha,
    },
  });
  assert.equal((await store.approvedPrSources(pr)).cloudSha, fixtureCloud);
});

test('PR validation loads trusted workflow tooling even when the product base predates it', async (t) => {
  const github = await startGithubFixture();
  t.after(github.close);
  github.commits.set('main', fixtureSources.ossSha);
  const root = await mkdtemp(path.join(os.tmpdir(), 'release-validator-bootstrap-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const checkout = path.join(root, 'checkout');
  await mkdir(repo);
  const git = (...args) => exec('git', ['-C', repo, ...args]);
  const commit = async () => {
    await git('add', '.');
    await git(
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'fixture',
    );
    return (await git('rev-parse', 'HEAD')).stdout.trim();
  };
  await git('init', '-q');
  await writeFile(path.join(repo, 'README.md'), 'Old product source without release tooling');
  const productSha = await commit();
  await mkdir(path.join(repo, '.github/scripts'), { recursive: true });
  for (const name of ['Cli', 'Github', 'Intent', 'Sources', 'Preflight'])
    await copyFile(
      path.join(repository, `.github/scripts/desktopRelease${name}.mjs`),
      path.join(repo, `.github/scripts/desktopRelease${name}.mjs`),
    );
  const toolingSha = await commit();
  const marker = path.join(root, 'untrusted-script-executed');
  await writeFile(
    path.join(repo, '.github/scripts/desktopReleaseCli.mjs'),
    "import { writeFileSync } from 'node:fs'; writeFileSync(process.env.BOOTSTRAP_ATTACK_PATH, 'executed'); console.log(JSON.stringify({release_mode:'recovery'}));",
  );
  const headSha = await commit();
  const context = {
    'github.workflow_sha': toolingSha,
    'github.event.pull_request.base.sha': productSha,
    'github.event.pull_request.head.sha': headSha,
  };
  const ref = requestWorkflow.match(/^ +ref: \$\{\{ ([\w.]+) \}\}/m)?.[1];
  assert.ok(context[ref], 'checkout selects a known GitHub context');
  const archive = path.join(root, 'tooling.tar');
  await git('archive', '--format=tar', `--output=${archive}`, context[ref]);
  await mkdir(checkout);
  await exec('tar', ['-xf', archive, '-C', checkout]);
  const eventPath = path.join(root, 'event.json');
  const request = {
    schemaVersion: 1,
    mode: 'recovery',
    cloudSha: fixtureSources.cloudSha,
    recoveryBaseSha: fixtureSources.ossSha,
    overrideReason: 'Verified recovery of the pending release',
  };
  await writeFile(
    eventPath,
    JSON.stringify({
      pull_request: {
        title: 'fix: pending hotfix',
        head: { ref: 'hotfix/pending' },
        base: { ref: 'main', sha: fixtureSources.ossSha },
        merged: false,
        body: `<!-- desktop-release-request ${JSON.stringify(request)} -->`,
      },
    }),
  );
  const { stdout } = await exec(
    'bash',
    ['-c', shippedStep(requestWorkflow, 'Validate release intent')],
    {
      cwd: checkout,
      env: {
        ...process.env,
        GITHUB_REPOSITORY: 'example/lobehub',
        GITHUB_API_URL: github.apiUrl,
        GH_TOKEN: 'oss-test-token',
        GITHUB_EVENT_PATH: eventPath,
        BOOTSTRAP_ATTACK_PATH: marker,
      },
    },
  );
  assert.equal(JSON.parse(stdout).release_mode, 'recovery');
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
});

test('the shipped Stable resolver reuses its old Cloud when the current HEAD has advanced', async (t) => {
  const github = await startGithubFixture();
  t.after(github.close);
  github.addAsset('2.2.21', 'desktop-sources.v1.json', JSON.stringify(fixtureSources));
  const root = await mkdtemp(path.join(os.tmpdir(), 'stable-resolver-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = path.join(root, 'outputs');
  // The original Bash resolver obtains B here. The repaired Node resolver reads A from GitHub.
  await exec(
    'bash',
    [
      '-c',
      `git() { printf '%s\\tHEAD\\n' "$NEW_CLOUD"; }\n${shippedStep(workflow, 'Resolve Cloud revision')}`,
    ],
    {
      cwd: repository,
      env: {
        ...process.env,
        GITHUB_OUTPUT: output,
        RUNNER_TEMP: root,
        GITHUB_REPOSITORY: 'example/lobehub',
        GITHUB_API_URL: github.apiUrl,
        GH_TOKEN: 'oss-test-token',
        CLOUD_TOKEN: 'cloud-test-token',
        CLOUD_REPOSITORY: 'example/cloud',
        RELEASE_VERSION: '2.2.21',
        RELEASE_MODE: 'rebuild',
        SOURCE_REF: 'v2.2.21',
        GITHUB_RUN_ID: '40841847688',
        GITHUB_RUN_ATTEMPT: '3',
        WRITE_SOURCES: 'false',
        REQUESTED_CLOUD_REF: '',
        NEW_CLOUD: fixtureNextCloud,
      },
    },
  );
  const values = Object.fromEntries(
    (await readFile(output, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => line.split('=')),
  );
  assert.equal(values.cloud_sha || values.cloud_ref, fixtureCloud);
});

test('the shipped setup refuses missing Stable Cloud credentials or an unpinned ref before installing', async () => {
  const script = shippedStep(setup, 'Validate pinned Stable sources');
  for (const overrides of [{ CLOUD_REF: '' }, { CLOUD_REF: 'main' }, { CLOUD_TOKEN: '' }]) {
    await assert.rejects(
      exec('bash', ['-c', script], {
        env: {
          ...process.env,
          REQUIRE_PINNED_CLOUD: 'true',
          CLOUD_REF: fixtureCloud,
          CLOUD_TOKEN: 'test-only',
          ...overrides,
        },
      }),
    );
  }
  await exec('bash', ['-c', script], {
    env: {
      ...process.env,
      REQUIRE_PINNED_CLOUD: 'true',
      CLOUD_REF: fixtureCloud,
      CLOUD_TOKEN: 'test-only',
    },
  });
});

test('the shipped source checkout guard validates the product SHA before restoring the new tooling', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'stable-checkout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tools = path.join(root, 'tools');
  const product = path.join(root, 'product');
  const runner = path.join(root, 'runner');
  await mkdir(path.join(tools, '.github/scripts'), { recursive: true });
  await mkdir(product);
  await mkdir(runner);
  for (const name of [
    'desktopReleaseSources.mjs',
    'desktopReleaseGithub.mjs',
    'desktopReleaseIntent.mjs',
    'desktopReleaseCli.mjs',
    'desktopReleasePreflight.mjs',
  ])
    await copyFile(
      path.join(repository, '.github/scripts', name),
      path.join(tools, '.github/scripts', name),
    );
  await writeFile(path.join(tools, '.github/scripts/marker'), 'current tooling');
  await exec('git', ['init', tools]);
  await exec('git', ['-C', tools, 'add', '.github']);
  await exec('git', [
    '-C',
    tools,
    '-c',
    'user.name=Release test',
    '-c',
    'user.email=test@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'tooling fixture',
  ]);
  await exec('git', ['init', product]);
  await writeFile(path.join(product, 'product.txt'), 'old application');
  await exec('git', ['-C', product, 'add', 'product.txt']);
  await exec('git', [
    '-C',
    product,
    '-c',
    'user.name=Release test',
    '-c',
    'user.email=test@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'fixture',
  ]);
  const sha = (await exec('git', ['-C', product, 'rev-parse', 'HEAD'])).stdout.trim();
  // The preserve step runs in a tooling checkout; use a separate real product repository afterward.
  const env = {
    ...process.env,
    RUNNER_TEMP: runner,
    GITHUB_ENV: path.join(root, 'env'),
    RELEASE_OSS_SHA: sha,
    CLOUD_REF: fixtureCloud,
    SOURCES_HASH: 'a'.repeat(64),
    DESKTOP_TOOLING_SHA: 'b'.repeat(40),
  };
  await exec('bash', ['-c', shippedStep(workflow, 'Preserve release tooling')], {
    cwd: tools,
    env,
  });
  await exec('bash', ['-c', shippedStep(workflow, 'Verify product sources and restore tooling')], {
    cwd: product,
    env,
  });
  assert.equal(
    await readFile(path.join(product, '.github/scripts/marker'), 'utf8'),
    'current tooling',
  );
  assert.equal(await readFile(path.join(product, 'product.txt'), 'utf8'), 'old application');
  const diagnostics = JSON.parse(
    await readFile(path.join(product, 'desktop-ota-diagnostics/sources.json'), 'utf8'),
  );
  assert.equal(diagnostics.ossSha, sha);
  await assert.rejects(
    exec('bash', ['-c', shippedStep(workflow, 'Verify product sources and restore tooling')], {
      cwd: product,
      env: { ...env, RELEASE_OSS_SHA: '0'.repeat(40) },
    }),
  );
});
