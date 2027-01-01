import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { findOneSided, PAIRS } from './go-api-changes.mjs';
import { findUnfollowed } from './go-engine-changes.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const query = 'go/pkg/api/store/queries/stats.sql';
const model = 'packages/database/src/models/message/stats.ts';
const missing = (files, body = '') => findOneSided(files, body).map((pair) => pair.missing);

describe('what Go and TypeScript both answer', () => {
  it('asks for the same change in the other language', () => {
    assert.deepEqual(missing([model, 'src/app.tsx']), ['Go']);
    assert.deepEqual(missing([query]), ['TypeScript']);
    assert.deepEqual(missing(['go/pkg/api/stats/stats.go']), ['TypeScript']);
    assert.deepEqual(missing([model, query]), []);
    assert.deepEqual(missing(['src/libs/oidc-provider/access-control.ts']), ['Go']);
    assert.deepEqual(missing(['go/pkg/api/identity/identity.go']), ['TypeScript']);
    // The change of one pair is none of another.
    assert.deepEqual(missing([model, 'go/pkg/api/identity/identity.go']), ['TypeScript', 'Go']);
  });

  it('leaves tests, documents and other code alone', () => {
    const files = [
      'go/pkg/api/server/server.go',
      'go/pkg/api/stats/stats_test.go',
      'packages/database/src/models/__tests__/messages/message.stats.test.ts',
      'packages/database/src/models/message/query.ts',
      'packages/database/src/utils/genWhere.test.ts',
    ];
    assert.deepEqual(missing(files), []);
    // A test is not the same change.
    assert.deepEqual(missing([model, 'go/pkg/api/stats/stats_test.go']), ['Go']);
  });

  it('takes a reason instead, but not the one about the agent engine', () => {
    assert.deepEqual(missing([model], '- Go API: only a type changed'), []);
    for (const body of ['- Go API: ...', '- Go API: N/A', '- Go engine: only a type changed'])
      assert.deepEqual(missing([model], body), ['Go'], body);
    const engine = 'packages/agent-runtime/src/core/runtime.ts';
    assert.deepEqual(findUnfollowed([engine], '- Go API: only a type changed'), [engine]);
  });

  it('names places that exist', () => {
    for (const { go, typescript } of PAIRS)
      for (const place of [...go, ...typescript])
        assert.ok(existsSync(path.join(root, place)), place);
  });
});

describe('the map for agents', () => {
  const map = read('.agents/skills/go-api/references/map.md');
  const places = [...map.matchAll(/`((?:apps|go|packages|proto|src)\/[^`]+)`/g)].map(
    ([, place]) => place,
  );

  it('has places that exist', () => {
    assert.ok(places.length > 10, String(places.length));
    for (const place of places) assert.ok(existsSync(path.join(root, place)), place);
  });

  it('has every procedure, and every place that is checked', () => {
    const procedures = [
      ...read('packages/trpc/src/goApi/methods.ts').matchAll(
        /'([\w.]+)': 'lobehub\.api\.v1\.(\w+)\/(\w+)'/g,
      ),
    ];
    assert.ok(procedures.length > 0);
    for (const [, procedure, service, method] of procedures) {
      assert.ok(map.includes(`\`${procedure}\``), procedure);
      assert.ok(map.includes(`\`${service}/${method}\``), method);
      assert.ok(
        PAIRS.some(({ name }) => name === service),
        service,
      );
    }
    for (const { go, typescript } of PAIRS)
      for (const place of [...go, ...typescript])
        assert.ok(
          places.some((known) => known.startsWith(place.replace(/\/$/, ''))),
          place,
        );
  });
});

describe('the command', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'go-api-changes-'));
  after(() => rmSync(directory, { force: true, recursive: true }));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.com', ...args], {
      cwd: directory,
    });
  const run = (env = {}) =>
    spawnSync(process.execPath, [path.join(root, '.github/scripts/go-api-changes.mjs')], {
      cwd: directory,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, PR_BODY: '', ...env },
    });

  it('reads what the pull request changes', () => {
    git('init', '-q');
    mkdirSync(path.join(directory, path.dirname(model)), { recursive: true });
    writeFileSync(path.join(directory, model), 'before');
    git('add', '.');
    git('commit', '-qm', 'before');
    writeFileSync(path.join(directory, model), 'after');
    git('commit', '-qam', 'after');

    const failed = run();
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stdout, /::error title=Go API::StatsService .* and Go did not change/);
    assert.ok(failed.stdout.includes(`changed: ${model}`));
    assert.ok(failed.stdout.includes(`its counterpart: ${query}`));
    assert.equal(run({ PR_BODY: '- Go API: only a name changed' }).status, 0);
    assert.equal(run({ PR_BRANCH: 'sync/main-to-canary-20261228' }).status, 0);
  });
});
