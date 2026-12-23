import './recoveryMocks.testHelper';

import { create, toBinary } from '@bufbuild/protobuf';
import { LOADING_FLAT } from '@lobechat/const';
import { asc, eq } from 'drizzle-orm';
import { expect, it } from 'vitest';

import { messages } from '@/database/schemas';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import {
  CommitRequestSchema,
  ModelResultSchema,
  RunRecordSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';

import { saveProgress } from './progress';
import { db, deployment, fixture, store, topicId } from './recovery.testHelper';
import { sha256 } from './state';

const answers = async () =>
  (
    await db
      .select()
      .from(messages)
      .where(eq(messages.topicId, topicId))
      .orderBy(asc(messages.createdAt), asc(messages.id))
  ).filter((row) => row.role === 'assistant');

it('shows an empty answer as soon as each later model request is reserved', async () => {
  const { turnId, acquired, request, dispatch } = await fixture();
  const { epoch, historyRev, model, provider } = acquired;
  await dispatch();
  const run = (iterationNo: number) =>
    create(RunRecordSchema, {
      iterationNo,
      attemptId: 'model-' + iterationNo,
      requestKey: 'request' + iterationNo,
      model,
      provider,
      response: { id: 'reply-' + iterationNo, role: 'assistant', content: 'answer ' + iterationNo },
    });
  await saveProgress(
    db,
    deployment,
    create(SaveProgressRequestSchema, { turnId, epoch, historyRev, run: run(1) }),
  );
  const next = { ...request, attemptId: 'model-2', requestKey: 'request2', iterationNo: 2 };
  await dispatch(next);
  const [first, placeholder, ...rest] = await answers();
  expect(rest).toEqual([]);
  expect(first).toMatchObject({ content: 'answer 1' });
  expect(placeholder).toMatchObject({
    content: LOADING_FLAT,
    parentId: first.id,
    metadata: { operationId: turnId },
  });
  // A retry of the same iteration keeps using that row.
  await dispatch({ ...next, attemptId: 'model-3', requestKey: 'request3' });
  expect(await answers()).toHaveLength(2);
  const result = create(ModelResultSchema, {
    attemptId: 'model-3',
    outputText: 'answer 2',
    finishReason: 'stop',
    causeId: acquired.plan!.causeId,
    runs: [{ ...run(2), attemptId: 'model-3', requestKey: 'request3' }],
  });
  await store.commit(
    create(CommitRequestSchema, {
      turnId,
      epoch,
      historyRev,
      seenSeq: 1n,
      commitId: 'commit',
      digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
      delta: { case: 'result', value: result },
    }),
  );
  expect(await answers()).toMatchObject([
    { id: first.id, content: 'answer 1' },
    { id: placeholder.id, content: 'answer 2' },
  ]);
});

it('does not repeat the saved answer when the next model request is interrupted', async () => {
  const { turnId, acquired, request, dispatch } = await fixture();
  const { epoch, historyRev, model, provider } = acquired;
  await dispatch();
  const saved = create(RunRecordSchema, {
    iterationNo: 1,
    attemptId: 'model-1',
    requestKey: 'request1',
    model,
    provider,
    response: {
      id: 'reply-1',
      role: 'assistant',
      content: 'answer 1',
      reasoning: 'thought 1',
    },
  });
  await saveProgress(
    db,
    deployment,
    create(SaveProgressRequestSchema, { turnId, epoch, historyRev, run: saved }),
  );
  await dispatch({ ...request, attemptId: 'model-2', requestKey: 'request2', iterationNo: 2 });
  // The Worker reports its last saved response as the output of the Turn.
  const result = create(ModelResultSchema, {
    attemptId: 'model-1',
    outputText: 'answer 1',
    reasoning: 'thought 1',
    finishReason: 'interrupted',
    errorMessage: 'Turn ended: interrupted',
    causeId: acquired.plan!.causeId,
    runs: [saved],
  });
  await store.commit(
    create(CommitRequestSchema, {
      turnId,
      epoch,
      historyRev,
      seenSeq: 1n,
      commitId: 'commit',
      digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
      delta: { case: 'result', value: result },
    }),
  );
  const [first, interrupted, ...rest] = await answers();
  expect(rest).toEqual([]);
  expect(first).toMatchObject({ content: 'answer 1', error: null });
  expect(first.reasoning).toMatchObject({ content: 'thought 1' });
  expect(interrupted).toMatchObject({ content: '', reasoning: null });
  expect(interrupted.error).toBeTruthy();
});
