// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { traceDownload } from './download';
import { openFixture } from './fixture.testHelper';

const patience = { everyMs: 1, forMs: 5 };
const never = vi.fn(async () => true);

beforeEach(() => {
  vi.stubEnv('ENABLE_AGENT_S3_TRACING', '1');
  never.mockClear();
});

describe('downloading a whole trace', () => {
  it('links to the finished trace, also after the recording is gone', async () => {
    const { archived, fixture, operation, stores } = openFixture('conversation');
    const file = { key: fixture.path, url: `signed:${fixture.path}?60` };
    expect(await traceDownload(operation, never, stores, patience)).toEqual(file);
    expect(await traceDownload(operation, never, archived, patience)).toEqual(file);
    const unconfigured = { snapshots: stores.snapshots };
    expect(await traceDownload(operation, never, unconfigured, patience)).toEqual(file);
    expect(never).not.toHaveBeenCalled();
  });

  it('does not link to a finished trace that is not there', async () => {
    const { archived, operation, stores } = openFixture('conversation', 'sealed');
    await expect(traceDownload(operation, never, stores, patience)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    await expect(traceDownload(operation, never, archived, patience)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const lost = { ...operation, traceS3Key: null };
    await expect(traceDownload(lost, never, stores, patience)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('asks Go for a file while the turn goes on', async () => {
    const { fixture, operation, stores } = openFixture('conversation', 'recording');
    const { latest } = openFixture('conversation', 'stage');
    const prepare = vi.fn(async () => {
      stores.recordings.putJson(`${fixture.root}latest.json`, latest);
      return true;
    });
    const { key, url } = await traceDownload(operation, prepare, stores, patience);
    expect(key).toBe(latest.stage!.key);
    expect(url).toBe(`signed:${key}?60`);
    expect(stores.recordings.files.has(key)).toBe(true);
    expect(prepare).toHaveBeenCalledOnce();

    // The file has everything that was published, so it is used again.
    await traceDownload(operation, prepare, stores, patience);
    expect(prepare).toHaveBeenCalledOnce();
    // Not after further steps.
    stores.recordings.putJson(`${fixture.root}latest.json`, { ...latest, revision: 2 });
    await expect(traceDownload(operation, never, stores, patience)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(never).toHaveBeenCalledOnce();
  });

  it('says so when Go does not know the turn or makes no file', async () => {
    const { archived, operation, stores } = openFixture('conversation', 'recording');
    for (const place of [stores, archived])
      for (const known of [true, false])
        await expect(
          traceDownload(operation, async () => known, place, patience),
        ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('follows a turn that ends in the meantime', async () => {
    const { fixture, operation, stores } = openFixture('conversation', 'recording');
    const ended = openFixture('conversation');
    const prepare = async () => {
      stores.recordings.putJson(`${fixture.root}latest.json`, ended.latest);
      return true;
    };
    // The caller read the operation before its end, so this place is still unknown.
    const { key } = await traceDownload(operation, prepare, stores, patience);
    expect(key).toBe(fixture.path);
  });
});
