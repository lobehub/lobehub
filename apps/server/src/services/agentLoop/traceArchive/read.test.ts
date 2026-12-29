// @vitest-environment node
import { sentRequests } from '@lobechat/agent-tracing/modelRequest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fixtureNames, openFixture } from './fixture.testHelper';
import { traceCalls, traceIndex, traceStep } from './read';

/** Requests nobody can restore, and why. */
const lostCalls: Record<string, Record<string, string>> = {
  lost: { 'call-2': 'missing' },
  requests: { 'extra-2': 'withheld' },
};
const page = { limit: 100, offset: 0 };
type Opened = ReturnType<typeof openFixture>;

const allSteps = async ({ operation, stores }: Pick<Opened, 'operation' | 'stores'>) => {
  const { covered, items } = await traceIndex(operation, page, stores);
  const steps = [];
  for (const { stepIndex } of items)
    steps.push(await traceStep(operation, { requests: true, stepIndex }, stores));
  return { covered, items, steps };
};

beforeEach(() => {
  vi.stubEnv('ENABLE_AGENT_S3_TRACING', '1');
});

describe('traces written by Go', () => {
  // Go does not keep the segments behind a gap, so there is nothing to compare.
  const complete = fixtureNames.filter((name) => !['gap', 'long', 'lost'].includes(name));

  it.each(complete)('reads the same steps of "%s" from both places', async (name) => {
    const opened = openFixture(name);
    const recorded = await allSteps(opened);
    const archived = await allSteps({ operation: opened.operation, stores: opened.archived });

    expect(recorded.covered).toBe(opened.latest.expectedSeq);
    expect(recorded.steps).toHaveLength(opened.snapshot!.steps.length);
    expect(archived.items).toEqual(recorded.items);
    for (const [i, { state, step, requests }] of recorded.steps.entries()) {
      expect(state).toBe('ready');
      expect(archived.steps[i].step).toEqual(step);
      expect(archived.steps[i].requests).toEqual(requests);
      expect(step).not.toHaveProperty('loop.inputSource');
      expect(step).not.toHaveProperty('contextEngine.pool');
    }
    expect(opened.stores.recordings.reads).not.toHaveLength(0);
  });

  it.each(fixtureNames)('restores the bytes the provider of "%s" got', async (name) => {
    const { archived, fixture, operation, snapshot, stores } = openFixture(name);
    const steps = snapshot!.steps;
    const calls = steps.flatMap(({ loop, stepIndex }) =>
      Object.keys((loop?.requests ?? {}) as object)
        .filter((llmCallId) => llmCallId in fixture.sent)
        .map((llmCallId) => ({ llmCallId, stepIndex })),
    );
    if (Object.keys(fixture.sent).length) expect(calls).not.toHaveLength(0);
    for (const { llmCallId, stepIndex } of calls) {
      const unavailable = lostCalls[name]?.[llmCallId];
      const sent = unavailable ? { unavailable } : { body: fixture.sent[llmCallId] };
      for (const place of [stores, archived]) {
        const { requests } = await traceStep(operation, { requests: true, stepIndex }, place);
        expect(requests!.find((one) => one.llmCallId === llmCallId)).toEqual({
          ...sent,
          llmCallId,
        });
      }
      // What a client does with a downloaded trace.
      expect(sentRequests(steps, stepIndex).get(llmCallId)).toEqual(sent);
    }
  });

  it('reads a turn that goes on, and one that waits for an approval', async () => {
    const running = openFixture('conversation', 'recording');
    expect(await allSteps(running)).toMatchObject({ covered: 3, steps: { length: 3 } });
    expect(await traceIndex(running.operation, page, running.stores)).toMatchObject({
      covered: 3,
      state: 'recording',
      version: 1,
    });

    const waiting = openFixture('approval', 'waiting');
    const { items, steps } = await allSteps(waiting);
    expect(items.map(({ stepType }) => stepType)).toContain('call_llm');
    expect(steps.at(-1)!.state).toBe('recording');
    // The place of the finished trace is known by then, and nothing is there.
    expect(waiting.operation.traceS3Key).toBe(waiting.fixture.path);
    expect(waiting.stores.snapshots).toMatchObject({ reads: [] });
  });

  it('shows how a turn failed', async () => {
    const { operation, snapshot, stores } = openFixture('failure');
    const { step } = await traceStep(operation, { stepIndex: 0 }, stores);
    expect(step.events).toEqual(snapshot!.steps[0].events);
    expect(JSON.stringify(step.events)).toContain('error');
  });

  it('adds results that arrived after the end', async () => {
    const late = openFixture('conversation', 'late');
    const before = openFixture('conversation', 'finished');
    const input = { stepIndex: 4 };
    const [now, then] = [
      await traceStep(late.operation, input, late.stores),
      await traceStep(before.operation, input, before.stores),
    ];
    expect(now.version).toBe(then.version + 1);
    expect(now.step.events!.length).toBeGreaterThan(then.step.events?.length ?? 0);
    expect((await traceStep(late.operation, input, late.archived)).step).toEqual(now.step);
    // An older revision stays readable while the recording is there.
    const pinned = await traceStep(
      late.operation,
      { ...input, version: then.version },
      late.stores,
    );
    expect(pinned.step).toEqual(then.step);
    await expect(
      traceStep(late.operation, { ...input, version: 1 }, late.archived),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('pages a long turn, with a comparison across it', async () => {
    const { archived, operation, snapshot, stores } = openFixture('long');
    for (const place of [stores, archived]) {
      const first = await traceIndex(operation, page, place);
      const second = await traceIndex(operation, { limit: 100, offset: first.nextOffset! }, place);
      expect([...first.items, ...second.items].map(({ stepIndex }) => stepIndex)).toEqual(
        snapshot!.steps.map(({ stepIndex }) => stepIndex),
      );
      expect(second.nextOffset).toBeUndefined();
      place === stores && place.recordings.reads.splice(0);
    }
    const input = { compareTo: 0, stepIndex: 133 };
    const recorded = await traceStep(operation, input, stores);
    const { reads } = stores.recordings;
    expect(reads.length).toBeLessThan(Object.keys(openFixture('long').fixture.objects).length);
    const finished = await traceStep(operation, input, archived);
    expect(recorded.step).toEqual(finished.step);
    expect(recorded.comparison).toEqual(finished.comparison);
    expect((recorded.step.contextEngine!.output as unknown[]).length).toBeGreaterThan(100);
  });
});

describe('where a trace is read from', () => {
  it('takes the finished trace when Go had to leave steps out', async () => {
    const { operation, stores } = openFixture('gap');
    const { items, unavailableSteps } = await traceIndex(operation, page, stores);
    // The recording ends before the gap.
    expect(items.map(({ stepIndex }) => stepIndex)).toEqual([0, 2, 3]);
    expect(unavailableSteps).toEqual([1]);
    await expect(traceStep(operation, { stepIndex: 1 }, stores)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await traceStep(operation, { stepIndex: 3 }, stores)).state).toBe('incomplete');
  });

  it('says which steps were lost while the turn goes on, and shows the others', async () => {
    const { latest, operation, stores } = openFixture('lost', 'recording');
    const { covered, items, unavailableSteps } = await traceIndex(operation, page, stores);
    expect(covered).toBe(latest.coveredSeq);
    expect(unavailableSteps?.length).toBeGreaterThan(0);
    expect(items.length + unavailableSteps!.length).toBe(covered);
    // Its request started in one of the lost steps.
    const { requests, step } = await traceStep(operation, { requests: true, stepIndex: 2 }, stores);
    expect(step.loop.inputSource).toBe('missing');
    expect(requests).toEqual([{ llmCallId: 'call-2', unavailable: 'missing' }]);
  });

  it('falls back to the finished trace when the recording is damaged', async () => {
    const { archived, fixture, operation, stores } = openFixture('conversation');
    const expected = await traceStep(operation, { stepIndex: 2 }, archived);
    const segments = Object.keys(fixture.objects).filter((name) => !name.startsWith('directory'));
    for (const damage of [
      (key: string) => stores.recordings.files.delete(key),
      (key: string) => stores.recordings.files.set(key, Buffer.from('not zstd')),
    ]) {
      for (const name of segments) damage(fixture.root + name);
      const { step } = await traceStep(operation, { stepIndex: 2 }, stores);
      expect(step).toEqual(expected.step);
    }
  });

  it('tells apart what is not ready, not recorded and gone', async () => {
    const { archived, fixture, operation, stores } = openFixture('conversation', 'sealed');
    const read = (changes: Partial<typeof operation>, place: typeof stores = stores) =>
      traceIndex({ ...operation, ...changes }, page, place);
    const reason = (promise: Promise<unknown>) =>
      promise.then(
        () => 'found',
        ({ code }) => code as string,
      );
    // It ended, and the finished trace is not there yet.
    expect(await reason(read({}))).toBe('found');
    // Nothing was published yet, and nothing is there any more.
    expect(await reason(read({ completedAt: null }, archived))).toBe('PRECONDITION_FAILED');
    expect(await reason(read({}, archived))).toBe('NOT_FOUND');
    // A server that does not know the bucket of recordings.
    expect(await reason(read({}, { ...archived, recordings: undefined! }))).toBe('NOT_FOUND');
    stores.recordings.reads.splice(0);
    expect(await reason(read({ traceS3Key: null }))).toBe('NOT_FOUND');
    const off = { loop: { deploymentId: 'test', tracePolicy: 'off' } };
    expect(await reason(read({ metadata: off }))).toBe('NOT_FOUND');
    vi.stubEnv('ENABLE_AGENT_S3_TRACING', '0');
    expect(await reason(read({ completedAt: null, traceS3Key: null }))).toBe('NOT_FOUND');
    expect(stores.recordings.reads).toEqual([]);

    // Another tenant with the same operation ID has another place.
    expect(await reason(read({ completedAt: null, userId: 'other' }))).not.toBe('found');
    // A manifest outside of the turn is not followed.
    const latest = `${fixture.root}latest.json`;
    const published = JSON.parse(Buffer.from(stores.recordings.files.get(latest)!).toString());
    stores.recordings.putJson(latest, {
      ...published,
      manifestKey: published.manifestKey.replace(fixture.root, 'agent-traces/v1/other/'),
    });
    expect(await reason(read({}))).not.toBe('found');
  });

  it('does not hide an outage behind another place', async () => {
    const { operation, stores } = openFixture('conversation');
    vi.spyOn(stores.recordings, 'getFileByteArray').mockRejectedValue(new Error('timeout'));
    await expect(traceIndex(operation, page, stores)).rejects.toThrow('timeout');
  });
});

describe('the times of model calls', () => {
  it.each(['compression', 'conversation', 'long', 'approval'])(
    'are in both places of "%s"',
    async (name) => {
      const { archived, operation, snapshot, stores } = openFixture(name);
      const recorded = await traceCalls(operation, page, stores);
      expect(await traceCalls(operation, page, archived)).toEqual(recorded);
      const ids = snapshot!.steps.flatMap(({ loop }) =>
        ((loop?.llmCalls ?? []) as { llmCallId: string }[]).map(({ llmCallId }) => llmCallId),
      );
      expect(ids).not.toHaveLength(0);
      expect(recorded.llmCalls.map(({ llmCallId }) => llmCallId)).toEqual(ids.slice(0, 100));
      if (ids.length > 100) {
        expect(recorded.nextOffset).toBe(100);
        const rest = await traceCalls(operation, { limit: 100, offset: 100 }, stores);
        expect(rest.llmCalls).toHaveLength(ids.length - 100);
      }
    },
  );

  it('are known while the turn goes on, without any content', async () => {
    const { operation, stores } = openFixture('conversation', 'recording');
    const { llmCalls } = await traceCalls(operation, page, stores);
    expect(llmCalls.length).toBeGreaterThan(0);
    for (const call of llmCalls)
      expect(
        Object.keys(call).filter(
          (key) =>
            ![
              'completedAtMs',
              'epoch',
              'iterationNo',
              'llmCallId',
              'model',
              'provider',
              'reservedAtMs',
              'status',
              'timing',
            ].includes(key),
        ),
      ).toEqual([]);
  });
});
