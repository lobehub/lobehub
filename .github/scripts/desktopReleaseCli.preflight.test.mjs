import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { parseIntent } from './desktopReleaseIntent.mjs';
import {
  mergedSha,
  preflightFixture,
  preflightRunId,
  previewSha,
} from './desktopReleasePreflight.testUtils.mjs';
import { fixtureCloud } from './desktopReleaseTestUtils.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('./desktopReleaseCli.mjs', import.meta.url));

async function fixture(t) {
  const data = await preflightFixture(t);
  const root = await mkdtemp(path.join(os.tmpdir(), 'desktop-pr-preflight-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const eventPath = path.join(root, 'event.json');
  await writeFile(eventPath, JSON.stringify({ pull_request: data.pr }));
  const env = {
    ...process.env,
    GH_TOKEN: 'oss-test-token',
    CLOUD_TOKEN: 'cloud-test-token',
    GITHUB_REPOSITORY: 'example/lobehub',
    CLOUD_REPOSITORY: 'example/cloud',
    GITHUB_API_URL: data.github.apiUrl,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_OUTPUT: path.join(root, 'outputs'),
    GITHUB_RUN_ID: preflightRunId,
    GITHUB_RUN_ATTEMPT: '1',
    RELEASE_VERSION: '2.2.22',
    RUNNER_TEMP: root,
  };
  return {
    ...data,
    root,
    env,
    eventPath,
    run: (command, overrides = {}) =>
      exec(process.execPath, [cli, command], { cwd: root, env: { ...env, ...overrides } }),
  };
}

test('the PR selector returns an exact Cloud SHA and the merge preview to type-check', async (t) => {
  const { run } = await fixture(t);
  const { stdout } = await run('select-pr-sources');
  const result = JSON.parse(stdout);
  assert.equal(result.cloud_sha, fixtureCloud);
  assert.equal(result.test_merge_sha, previewSha);
  assert.equal(result.preflight_required, true);
});

test('a weekly release cannot be published before its PR source pair passes preflight', async (t) => {
  const { pr, eventPath, run } = await fixture(t);
  pr.merged = true;
  pr.state = 'closed';
  pr.merge_commit_sha = mergedSha;
  await writeFile(eventPath, JSON.stringify({ pull_request: pr }));
  await assert.rejects(run('prepare-release'), (error) => /preflight/i.test(error.stderr));
});

test('editing the requested Cloud during preflight cannot lock the old selection', async (t) => {
  const { pr, run, checks, store } = await fixture(t);
  const pair = await store.prSources(pr);
  pr.body =
    '<!-- desktop-release-request {"schemaVersion":1,"mode":"initialize","cloudSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"} -->';
  await assert.rejects(
    run('record-pr-preflight', {
      CLOUD_REF: fixtureCloud,
      PREFLIGHT_HEAD_SHA: pair.headSha,
      PREFLIGHT_BASE_SHA: pair.baseSha,
      PREFLIGHT_TREE_SHA: pair.treeSha,
    }),
    (error) => /Cloud.*changed|Cloud.*match/i.test(error.stderr),
  );
  assert.equal(checks.length, 0);
});

test('the real CLI carries the checked PR Cloud through merge and publication without consulting HEAD', async (t) => {
  const { pr, github, store, root, eventPath, run } = await fixture(t);
  const pair = await store.prSources(pr);
  await run('record-pr-preflight', {
    CLOUD_REF: fixtureCloud,
    PREFLIGHT_HEAD_SHA: pair.headSha,
    PREFLIGHT_BASE_SHA: pair.baseSha,
    PREFLIGHT_TREE_SHA: pair.treeSha,
  });
  assert.equal(JSON.parse((await run('select-pr-sources')).stdout).preflight_required, false);
  pr.merged = true;
  pr.state = 'closed';
  pr.merge_commit_sha = mergedSha;
  github.commits.set('v2.2.22', mergedSha);
  github.state.rejectHead = true;
  await writeFile(eventPath, JSON.stringify({ pull_request: pr }));
  await run('prepare-release');
  const body = await readFile(path.join(root, 'desktop-release-body.md'), 'utf8');
  const intent = parseIntent(body);
  assert.equal(intent.cloudSha, fixtureCloud);
  assert.equal(intent.mergeSha, mergedSha);
  assert.equal(intent.preflight.headSha, pr.head.sha);
  github.releases.get('2.2.22').body = body;
  await writeFile(eventPath, JSON.stringify({ action: 'published', release: { body } }));
  await run('resolve', {
    GITHUB_EVENT_NAME: 'release',
    RELEASE_MODE: 'auto',
    WRITE_SOURCES: 'true',
  });
  const sources = await store.readSources('2.2.22');
  assert.equal(sources.cloudSha, fixtureCloud);
  assert.equal(sources.ossSha, mergedSha);
  assert.equal(sources.selection, 'pinned');
});
