import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  COPIED,
  findUnfollowed,
  needsComparison,
  readReason,
  SHARED,
} from './go-engine-changes.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const engine = 'packages/agent-runtime/src/core/runtime.ts';

describe('code that both engines have', () => {
  it('asks for the same change in Go', () => {
    assert.deepEqual(findUnfollowed([engine, 'src/app.tsx'], ''), [engine]);
    assert.deepEqual(findUnfollowed([engine, 'go/loop/engine/engine.go'], ''), []);
    assert.deepEqual(findUnfollowed([engine, 'go/gateway/mux.go'], ''), [engine]);
    assert.deepEqual(findUnfollowed([engine, 'go/loop/README.md'], ''), [engine]);
  });

  it('leaves tests, documents and other code alone', () => {
    const files = [
      'packages/agent-runtime/src/core/__tests__/runtime.test.ts',
      'packages/context-engine/src/engine.test.ts',
      'packages/model-runtime/README.md',
      'packages/model-bank/src/aiModels/openai.ts',
      'src/store/chat/index.ts',
    ];
    assert.deepEqual(findUnfollowed(files, ''), []);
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

describe('the comparison of both engines', () => {
  it('runs for what either engine runs', () => {
    for (const file of [
      engine,
      'packages/agent-runtime/src/core/runtime.test.ts',
      'go/loop/engine/engine.go',
      'go/go.mod',
      'packages/model-bank/src/aiModels/openai.ts',
      'packages/builtin-tool-web-browsing/src/manifest.ts',
      '.github/workflows/go-loop-parity.yml',
    ])
      assert.equal(needsComparison([file]), true, file);
  });

  it('is left out for the rest', () => {
    assert.equal(needsComparison(['src/app.tsx', 'go/gateway/mux.go', 'go/loop/README.md']), false);
  });

  it('names places that exist', () => {
    for (const place of [...COPIED, ...SHARED.filter((name) => name.endsWith('/'))])
      assert.ok(existsSync(path.join(root, place)), place);
  });
});

describe('the command', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'go-engine-changes-'));
  after(() => rmSync(directory, { force: true, recursive: true }));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.com', ...args], {
      cwd: directory,
    });
  const run = (command, env = {}) =>
    spawnSync(
      process.execPath,
      [path.join(root, '.github/scripts/go-engine-changes.mjs'), command],
      {
        cwd: directory,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: '', PR_BODY: '', ...env },
      },
    );

  it('reads what the pull request changes', () => {
    git('init', '-q');
    mkdirSync(path.join(directory, path.dirname(engine)), { recursive: true });
    writeFileSync(path.join(directory, engine), 'before');
    git('add', '.');
    git('commit', '-qm', 'before');
    // Moved away: what Go has a copy of is gone.
    git('mv', engine, 'moved.ts');
    git('commit', '-qm', 'after');

    const failed = run('check');
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stdout, /::error title=Go agent engine::1 changed/);
    assert.ok(failed.stdout.includes(engine));
    assert.equal(run('check', { PR_BODY: '- Go engine: only moved' }).status, 0);

    const output = path.join(directory, 'output');
    assert.equal(run('scope', { GITHUB_OUTPUT: output }).status, 0);
    assert.equal(readFileSync(output, 'utf8'), 'compare=true\n');
  });
});
