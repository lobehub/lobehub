import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { COPIED, findUnfollowed, GO_ENGINE, isSkipped, readReason } from './go-engine-changes.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const engine = 'packages/agent-runtime/src/core/runtime.ts';

describe('code that both engines have', () => {
  it('asks for the same change in Go', () => {
    assert.deepEqual(findUnfollowed([engine, 'src/app.tsx'], ''), [engine]);
    assert.deepEqual(findUnfollowed([engine, 'go/internal/agentruntime/engine/engine.go'], ''), []);
    assert.deepEqual(findUnfollowed([engine, 'go/internal/agentgateway/mux.go'], ''), [engine]);
    assert.deepEqual(findUnfollowed([engine, 'go/internal/agentruntime/README.md'], ''), [engine]);
    assert.deepEqual(findUnfollowed([engine, 'go/pkg/mtls/mtls.go'], ''), [engine]);
    // A single file that Go copied, in a package it otherwise has nothing of.
    const text = 'packages/builtin-tool-auv/src/commands.ts';
    assert.deepEqual(findUnfollowed([text, 'packages/builtin-tool-auv/src/manifest.ts'], ''), [
      text,
    ]);
    const signal = 'packages/builtin-tool-auv/src/repeatSignal.ts';
    assert.deepEqual(findUnfollowed([signal], ''), [signal]);
    const digest = 'packages/utils/src/stableJsonDigest.ts';
    assert.deepEqual(findUnfollowed([digest, 'go/pkg/js/digest.go'], ''), []);
    const card = 'packages/model-bank/src/aiModels/openai.ts';
    assert.deepEqual(findUnfollowed([card], ''), [card]);
    assert.deepEqual(findUnfollowed([card, 'go/pkg/modelbank/catalog.json'], ''), []);
  });

  it('leaves tests, documents and other code alone', () => {
    const files = [
      'packages/agent-runtime/src/core/__tests__/runtime.test.ts',
      'packages/context-engine/src/engine.test.ts',
      'packages/model-runtime/README.md',
      'packages/model-bank/src/const/ttsParameters.ts',
      'src/store/chat/index.ts',
    ];
    assert.deepEqual(findUnfollowed(files, ''), []);
  });

  it('names places that exist', () => {
    for (const place of [...COPIED, ...GO_ENGINE])
      assert.ok(existsSync(path.join(root, place)), place);
  });

  it('has a map for agents with places that exist', () => {
    const map = readFileSync(
      path.join(root, '.agents/skills/go-agent-engine/references/map.md'),
      'utf8',
    );
    const places = [...map.matchAll(/`((?:apps|go|packages)\/[^`]+)`/g)].map(([, place]) => place);
    assert.ok(places.length > 50, String(places.length));
    for (const place of places) assert.ok(existsSync(path.join(root, place)), place);
  });

  it('takes a reason instead', () => {
    for (const body of [
      '- Go engine: only the log line changed',
      '**Go engine**: Not needed: the CLI alone runs this',
      'Text\r\n* go engine: the browser alone runs this\r\nmore',
    ])
      assert.deepEqual(findUnfollowed([engine], body), [], body);
  });

  it('takes no placeholder for a reason', () => {
    for (const body of [
      undefined,
      '',
      '- Go engine: ...',
      '- Go engine:',
      '- Go engine: N/A',
      '- Go engine: Not needed',
      '- Go engine: not needed: TBD',
      '<!-- - Go engine: only the log line changed -->',
      'The Go engine: is not on a line of its own',
      '- Go engine: <!-- why it needs no change -->',
    ])
      assert.equal(readReason(body), undefined, body);
  });
});

describe('pull requests that bring what was checked before', () => {
  it('skips bots, releases and syncs', () => {
    for (const pr of [
      { author: 'renovate[bot]', authorType: 'Bot' },
      { author: 'lobehubbot', authorType: 'User' },
      { title: '🚀 release: 20261228' },
      { branch: 'hotfix/v2.3.12' },
      { branch: 'release/v2.4.0' },
      { branch: 'sync/main-to-canary-20261228' },
    ])
      assert.equal(isSkipped(pr), true, JSON.stringify(pr));
  });

  it('checks everybody else', () => {
    for (const pr of [
      {},
      { author: 'someone', authorType: 'User', branch: 'feat/x', title: '✨ feat: x' },
      { branch: 'fix/release/x' },
      { title: '🐛 fix: 🚀 release: x' },
    ])
      assert.equal(isSkipped(pr), false, JSON.stringify(pr));
  });
});

describe('the command', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'go-engine-changes-'));
  after(() => rmSync(directory, { force: true, recursive: true }));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.com', ...args], {
      cwd: directory,
    });
  const run = (env = {}) =>
    spawnSync(process.execPath, [path.join(root, '.github/scripts/go-engine-changes.mjs')], {
      cwd: directory,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, PR_BODY: '', ...env },
    });

  it('reads what the pull request changes', () => {
    git('init', '-q');
    mkdirSync(path.join(directory, path.dirname(engine)), { recursive: true });
    writeFileSync(path.join(directory, engine), 'before');
    git('add', '.');
    git('commit', '-qm', 'before');
    // Moved away: what Go has a copy of is gone.
    git('mv', engine, 'moved.ts');
    git('commit', '-qm', 'after');

    const failed = run();
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stdout, /::error title=Go agent engine::1 changed/);
    assert.ok(failed.stdout.includes(engine));
    assert.equal(run({ PR_BODY: '- Go engine: only moved' }).status, 0);
    assert.equal(run({ PR_BRANCH: 'sync/main-to-canary-20261228' }).status, 0);
    assert.equal(run({ PR_AUTHOR: 'renovate[bot]', PR_AUTHOR_TYPE: 'Bot' }).status, 0);
    assert.equal(run({ PR_AUTHOR: 'someone', PR_AUTHOR_TYPE: 'User' }).status, 1);
  });
});
