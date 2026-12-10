import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  preflightFixture,
  preflightRunId,
  previewSha,
} from './desktopReleasePreflight.testUtils.mjs';
import { fixtureCloud, fixtureNextCloud } from './desktopReleaseTestUtils.mjs';

test('release PR selection skips newer OSS code and allows a package version bump', async (t) => {
  const { store } = await preflightFixture(t);
  assert.equal(await store.findCloudForOss(previewSha), fixtureCloud);
});

test('Cloud-only fixes after a gitlink update remain eligible for release selection', async (t) => {
  const { store, history, gitlinks, github } = await preflightFixture(t);
  const cloudOnly = 'e'.repeat(40);
  history.unshift({ sha: cloudOnly, parents: [{ sha: fixtureNextCloud }] });
  gitlinks.set(cloudOnly, gitlinks.get(fixtureCloud));
  github.state.cloud = cloudOnly;
  assert.equal(await store.findCloudForOss(previewSha), cloudOnly);
});

test('a merged side branch cannot displace the latest matching Cloud mainline state', async (t) => {
  const { store, history, gitlinks } = await preflightFixture(t);
  const side = 'f'.repeat(40);
  history[0].parents.push({ sha: side });
  history.splice(1, 0, { sha: side, parents: [{ sha: fixtureCloud }] });
  gitlinks.set(side, gitlinks.get(fixtureCloud));
  assert.equal(await store.findCloudForOss(previewSha), fixtureCloud);
});

test('candidate traversal stays anchored to the captured Cloud HEAD', async (t) => {
  const { store, github, historyHeads } = await preflightFixture(t);
  await store.findCloudForOss(previewSha);
  assert.deepEqual(historyHeads, [github.state.cloud]);
});

test('workflow changes cannot be mistaken for source equivalence', async (t) => {
  const { store, github, trees } = await preflightFixture(t);
  github.state.comparison = {
    status: 'ahead',
    total_commits: 1,
    files: [{ filename: '.github/workflows/build.yml' }],
  };
  trees.get('3'.repeat(40)).find((entry) => entry.path === '.github').sha = 'd'.repeat(40);
  await assert.rejects(store.findCloudForOss(previewSha), /matching|compatible|Cloud/i);
});

test('a file mode change prevents automatic Cloud source matching', async (t) => {
  const { store, trees } = await preflightFixture(t);
  trees.get('3'.repeat(40)).find((entry) => entry.path === 'package.json').mode = '100755';
  await assert.rejects(store.findCloudForOss(previewSha), /matching|compatible|Cloud/i);
});

test('manual preflight cannot execute a fork PR against the private Cloud overlay', async (t) => {
  const { store, pr } = await preflightFixture(t);
  pr.head.repo.full_name = 'outsider/fork';
  await assert.rejects(store.prSources(pr), /same-repository/i);
});

test('a dependency change is not mistaken for a version-only release bump', async (t) => {
  const { store, packages } = await preflightFixture(t);
  packages.get(previewSha).dependencies.react = '20.0.0';
  await assert.rejects(store.findCloudForOss(previewSha), /matching|compatible|Cloud/i);
});

test('successful preflight pins a Cloud SHA independently of subsequent Cloud HEAD', async (t) => {
  const { store, pr, github, checks } = await preflightFixture(t);
  const pair = { ...(await store.prSources(pr)), cloudSha: fixtureCloud };
  await store.recordPrPreflight(pr, pair, preflightRunId);
  github.state.cloud = fixtureNextCloud;
  const approved = await store.approvedPrSources(pr);
  assert.equal(approved.cloudSha, fixtureCloud);
  assert.equal(approved.preflight.headSha, pr.head.sha);
  assert.equal(approved.preflight.checkRunId, checks[0].id);
});

test('a bound release can validate its exact proof after another successful preflight', async (t) => {
  const { store, pr } = await preflightFixture(t);
  const pair = { ...(await store.prSources(pr)), cloudSha: fixtureCloud };
  const first = await store.recordPrPreflight(pr, pair, preflightRunId);
  await store.recordPrPreflight(pr, pair, preflightRunId);
  const approved = await store.approvedPrSources(pr, fixtureCloud, first.preflight.checkRunId);
  assert.equal(approved.preflight.checkRunId, first.preflight.checkRunId);
});

test('only an actual successful preflight job can approve a source pair', async (t) => {
  const { store, pr, job, checks } = await preflightFixture(t);
  job.conclusion = 'failure';
  await assert.rejects(
    store.recordPrPreflight(
      pr,
      { ...(await store.prSources(pr)), cloudSha: fixtureCloud },
      preflightRunId,
    ),
    /preflight|successful/i,
  );
  assert.equal(checks.length, 0);
});

for (const stage of [
  'Type check desktop sources',
  'Build desktop sources (darwin-arm64)',
  'Build desktop sources (darwin-x64)',
  'Build desktop sources (win32-x64)',
  'Build desktop sources (linux-x64)',
]) {
  test(`an unsuccessful ${stage} prevents approval despite a green aggregate job`, async (t) => {
    const { store, pr, stageJobs, checks } = await preflightFixture(t);
    stageJobs.find((job) => job.name === stage).conclusion = 'failure';
    await assert.rejects(
      store.recordPrPreflight(
        pr,
        { ...(await store.prSources(pr)), cloudSha: fixtureCloud },
        preflightRunId,
      ),
      /successful|preflight|stage/i,
    );
    assert.equal(checks.length, 0);
  });
}

test('a later failed rebuild invalidates cached approval for the affected stage', async (t) => {
  const { store, pr, stageJobs } = await preflightFixture(t);
  await store.recordPrPreflight(
    pr,
    { ...(await store.prSources(pr)), cloudSha: fixtureCloud },
    preflightRunId,
  );
  stageJobs[1].conclusion = 'failure';
  assert.equal(await store.approvedPrSources(pr), null);
});

test('a typecheck-only legacy receipt cannot authorize the stronger release gate', async (t) => {
  const { store, pr, checks } = await preflightFixture(t);
  await store.recordPrPreflight(
    pr,
    { ...(await store.prSources(pr)), cloudSha: fixtureCloud },
    preflightRunId,
  );
  checks[0].output.summary = checks[0].output.summary.replace(
    /"schemaVersion":\d+/,
    '"schemaVersion":1',
  );
  assert.equal(await store.approvedPrSources(pr), null);
});

test('an approval from a different app or workflow cannot authorize publication', async (t) => {
  const { store, pr, checks, run } = await preflightFixture(t);
  await store.recordPrPreflight(
    pr,
    { ...(await store.prSources(pr)), cloudSha: fixtureCloud },
    preflightRunId,
  );
  checks[0].app.slug = 'another-app';
  assert.equal(await store.approvedPrSources(pr), null);
  checks[0].app.slug = 'github-actions';
  run.path = '.github/workflows/unrelated.yml';
  assert.equal(await store.approvedPrSources(pr), null);
});

test('a changed merge tree invalidates an otherwise successful source approval', async (t) => {
  const { store, pr, commits } = await preflightFixture(t);
  await store.recordPrPreflight(
    pr,
    { ...(await store.prSources(pr)), cloudSha: fixtureCloud },
    preflightRunId,
  );
  commits.get(previewSha).commit.tree.sha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  assert.equal(await store.approvedPrSources(pr), null);
});

for (const changed of ['head', 'base']) {
  test(`a changed PR ${changed} requires preflight again even when the merge tree is unchanged`, async (t) => {
    const { store, pr, commits, github } = await preflightFixture(t);
    await store.recordPrPreflight(
      pr,
      { ...(await store.prSources(pr)), cloudSha: fixtureCloud },
      preflightRunId,
    );
    const preview = structuredClone(commits.get(previewSha));
    const next = 'cccccccccccccccccccccccccccccccccccccccc';
    if (changed === 'head') {
      pr.head.sha = next;
      preview.parents[1].sha = next;
    } else {
      github.commits.set('main', next);
      preview.parents[0].sha = next;
    }
    pr.merge_commit_sha = 'dddddddddddddddddddddddddddddddddddddddd';
    preview.sha = pr.merge_commit_sha;
    commits.set(preview.sha, preview);
    assert.equal(await store.approvedPrSources(pr), null);
  });
}

test('a requested Cloud override must itself pass preflight', async (t) => {
  const { store, pr } = await preflightFixture(t);
  await store.recordPrPreflight(
    pr,
    { ...(await store.prSources(pr)), cloudSha: fixtureCloud },
    preflightRunId,
  );
  assert.equal(await store.approvedPrSources(pr, fixtureNextCloud), null);
});

test('trusted target-event preflight is valid when GitHub associates the run with the base SHA', async (t) => {
  const { store, pr, run } = await preflightFixture(t);
  run.event = 'pull_request_target';
  run.head_sha = pr.base.sha;
  await store.recordPrPreflight(
    pr,
    { ...(await store.prSources(pr)), cloudSha: fixtureCloud },
    preflightRunId,
  );
  assert.equal((await store.approvedPrSources(pr)).cloudSha, fixtureCloud);
});

test('a PR source change during preflight cannot publish a stale approval', async (t) => {
  const { store, pr, commits, checks } = await preflightFixture(t);
  const pair = { ...(await store.prSources(pr)), cloudSha: fixtureCloud };
  commits.get(previewSha).commit.tree.sha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  await assert.rejects(store.recordPrPreflight(pr, pair, preflightRunId), /changed|stale|match/i);
  assert.equal(checks.length, 0);
});
