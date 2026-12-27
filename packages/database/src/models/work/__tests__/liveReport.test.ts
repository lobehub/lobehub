// @vitest-environment node
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { works, workVersions } from '../../../schemas';
import { WorkModel } from '..';
import type { RegisterLiveReportWorkParams } from '../liveReport';
import { registerLiveReportWork } from '../liveReport';
import {
  agentId,
  cleanupWorkTestData,
  seedWorkTestData,
  serverDB,
  threadId,
  topicId,
  userId,
} from './_fixtures';

beforeEach(seedWorkTestData);
afterEach(cleanupWorkTestData);

const surfaceId = 'ls-live-report-surface';

const reportParams = (
  overrides: Partial<RegisterLiveReportWorkParams> = {},
): RegisterLiveReportWorkParams => ({
  changeType: 'created',
  surfaceId,
  title: 'Weekly revenue',
  toolIdentifier: 'builtin-live-report',
  toolName: 'createLiveReport',
  ...overrides,
});

const readVersions = (workId: string) =>
  serverDB
    .select()
    .from(workVersions)
    .where(eq(workVersions.workId, workId))
    .orderBy(asc(workVersions.version));

describe('registerLiveReportWork', () => {
  it('registers a private live_report Work keyed by the surface id with full provenance', async () => {
    const work = await registerLiveReportWork(
      { db: serverDB, userId },
      reportParams({
        agentId,
        description: '  Revenue   by\n week  ',
        latestOkRunId: 'ls-run-1',
        messageId: null,
        rootOperationId: 'op-live-report',
        threadId,
        toolCallId: 'call-live-report-1',
        topicId,
      }),
    );

    const [row] = await serverDB.select().from(works).where(eq(works.id, work.id));
    expect(row).toMatchObject({
      description: 'Revenue by week',
      originAgentId: agentId,
      originThreadId: threadId,
      originTopicId: topicId,
      resourceId: surfaceId,
      resourceType: 'live_report',
      title: 'Weekly revenue',
      toolIdentifier: 'builtin-live-report',
      toolName: 'createLiveReport',
      type: 'live_report',
      userId,
      visibility: 'private',
      workspaceId: null,
    });

    const [version] = await readVersions(work.id);
    expect(version).toMatchObject({
      agentId,
      changeType: 'created',
      content: null,
      description: 'Revenue by week',
      identifier: null,
      rootOperationId: 'op-live-report',
      threadId,
      title: 'Weekly revenue',
      toolCallId: 'call-live-report-1',
      topicId,
      version: 1,
    });
    expect(version.metadata).toEqual({
      liveReport: { latestOkRunId: 'ls-run-1', surfaceId },
    });
  });

  it('defaults latestOkRunId and description to null and honours an explicit visibility', async () => {
    const work = await registerLiveReportWork(
      { db: serverDB, userId },
      reportParams({ visibility: 'public' }),
    );

    const [row] = await serverDB.select().from(works).where(eq(works.id, work.id));
    expect(row.visibility).toBe('public');
    expect(row.description).toBeNull();

    const [version] = await readVersions(work.id);
    expect(version.description).toBeNull();
    expect(version.metadata).toEqual({ liveReport: { latestOkRunId: null, surfaceId } });
  });
});

describe('WorkModel.registerLiveReport', () => {
  it('reuses the same Work for a refresh and appends a version with the new latest ok run', async () => {
    const model = new WorkModel(serverDB, userId);

    const created = await model.registerLiveReport(
      reportParams({
        latestOkRunId: 'ls-run-1',
        rootOperationId: 'op-live-report-create',
        toolCallId: 'call-create',
      }),
    );
    const refreshed = await model.registerLiveReport(
      reportParams({
        changeType: 'updated',
        description: 'Refreshed numbers',
        latestOkRunId: 'ls-run-2',
        rootOperationId: 'op-live-report-refresh',
        title: 'Weekly revenue (refreshed)',
        toolCallId: 'call-refresh',
        toolName: 'refreshLiveReport',
      }),
    );

    expect(refreshed.id).toBe(created.id);
    const rows = await serverDB.select().from(works).where(eq(works.resourceId, surfaceId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      description: 'Refreshed numbers',
      title: 'Weekly revenue (refreshed)',
      toolName: 'refreshLiveReport',
    });

    const versions = await readVersions(created.id);
    expect(versions.map((v) => [v.version, v.changeType])).toEqual([
      [1, 'created'],
      [2, 'updated'],
    ]);
    expect(versions[1].metadata).toEqual({
      liveReport: { latestOkRunId: 'ls-run-2', surfaceId },
    });

    // live_report rows only surface on read paths that explicitly opt in.
    expect(await model.listByRootOperation({ rootOperationId: 'op-live-report-refresh' })).toEqual(
      [],
    );
    const optedIn = await model.listByRootOperation({
      includeLiveReportWorks: true,
      rootOperationId: 'op-live-report-refresh',
    });
    expect(optedIn).toHaveLength(1);
    expect(optedIn[0]).toMatchObject({
      id: created.id,
      type: 'live_report',
      version: { changeType: 'updated', toolCallId: 'call-refresh', version: 2 },
    });
  });

  it('dedupes a replayed tool call instead of appending another version', async () => {
    const model = new WorkModel(serverDB, userId);
    const params = reportParams({ toolCallId: 'call-replayed' });

    const first = await model.registerLiveReport(params);
    const replay = await model.registerLiveReport(params);

    expect(replay.id).toBe(first.id);
    expect(await readVersions(first.id)).toHaveLength(1);
  });
});
