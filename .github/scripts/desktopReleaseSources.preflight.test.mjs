import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resolveSources } from './desktopReleaseSources.mjs';

const ossSha = '483c4a343e437bf6e812b5f71a9a47ce7b5c7be4';
const cloudSha = 'bae4221819d5d3090a606610e6af3c28715749aa';
const preflight = {
  headSha: ossSha,
  baseSha: '90659e0ed1327cd9bccb065d30b8edd09a8e9064',
  treeSha: '1111111111111111111111111111111111111111',
  runId: '1234',
  jobId: 4567,
  checkRunId: 8901,
};

function fixture() {
  const records = new Map();
  return {
    records,
    store: {
      readSources: async (version) => records.get(version) ?? null,
      createSources: async (version, record) => {
        records.set(version, record);
        return true;
      },
    },
  };
}

const request = {
  mode: 'initialize',
  version: '2.3.7',
  ossSha,
  firstRelease: true,
  write: true,
  evidence: { runId: '5678', runAttempt: 1 },
};

test('an ordinary release without PR preflight cannot lock an unrelated Cloud HEAD', async () => {
  const { store, records } = fixture();
  await assert.rejects(
    resolveSources(request, {
      store,
      latestCloud: async () => cloudSha,
      assertCloudCommit: async () => {},
    }),
    /preflight|pinned/i,
  );
  assert.equal(records.size, 0);
});

test('publication consumes the checked Cloud pair even after Cloud HEAD advances', async () => {
  const { store, records } = fixture();
  const result = await resolveSources(
    { ...request, cloudSha, preflight },
    {
      store,
      latestCloud: () => assert.fail('publication must not select Cloud HEAD'),
      assertCloudCommit: async () => {},
      assertPreflight: async () => {},
    },
  );
  assert.equal(result.sources.cloudSha, cloudSha);
  assert.equal(records.get('2.3.7').preflight.checkRunId, 8901);
  assert.equal(result.sources.selection, 'pinned');
});

test('a failed preflight proof cannot leave a source lock behind', async () => {
  const { store, records } = fixture();
  await assert.rejects(
    resolveSources(
      { ...request, cloudSha, preflight },
      {
        store,
        assertCloudCommit: async () => {},
        assertPreflight: async () => {
          throw new Error('Preflight checked an older PR head');
        },
      },
    ),
    /older PR head/,
  );
  assert.equal(records.size, 0);
});

test('manual recovery cannot create a new unverified source lock', async () => {
  const { store, records } = fixture();
  await assert.rejects(
    resolveSources(
      {
        ...request,
        mode: 'recovery',
        cloudSha,
        recoveryBaseSha: preflight.baseSha,
        overrideReason: 'Repair a failed Desktop release',
      },
      {
        store,
        assertCloudCommit: async () => {},
      },
    ),
    /preflight/i,
  );
  assert.equal(records.size, 0);
});
