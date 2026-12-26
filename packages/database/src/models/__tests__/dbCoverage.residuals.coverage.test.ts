// @vitest-environment node
import type { OperationClassificationResult, OperationFeedback } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  acceptances,
  agentOperations,
  agents,
  operationAnalyses,
  projects,
  topics,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DeviceExecGrantModel } from '../deviceExecGrant';
import { OperationAnalysisModel } from '../operationAnalysis';
import { ProjectSiteModel } from '../projectReview';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'dbcov-residuals-user';
const otherUserId = 'dbcov-residuals-other-user';
const workspaceId = 'dbcov-residuals-ws';
const otherWorkspaceId = 'dbcov-residuals-ws-other';
const projectId = 'dbcov-residuals-project';
const topicId = 'tpc_dbcov_residuals';
const operationId = 'op_dbcov_residuals';
const agentId = 'dbcov-residuals-agent';

const feedback = (): OperationFeedback => ({
  confidence: 0.9,
  evidence: [{ cue: 'correction', excerpt: '不对' }],
  fault: null,
  feedbackVersion: 'v3',
  labels: { aspect: ['content'], emotion: ['calm'], reaction: ['correct'] },
  reason: 'residual coverage',
  result: 'not_satisfied',
  targetMessageId: 'msg_dbcov_assistant',
  triggerMessageId: 'msg_dbcov_user',
});

beforeEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values([
    { id: workspaceId, name: 'WS', primaryOwnerId: userId, slug: workspaceId },
    { id: otherWorkspaceId, name: 'Other WS', primaryOwnerId: userId, slug: otherWorkspaceId },
  ]);
  await serverDB.insert(projects).values({ id: projectId, name: 'Residuals', userId });
  await serverDB.insert(topics).values({ id: topicId, userId });
  await serverDB
    .insert(agentOperations)
    .values({ id: operationId, status: 'done', topicId, userId });
  await serverDB.insert(agents).values({ id: agentId, slug: agentId, userId });
});

afterEach(async () => {
  await serverDB.delete(operationAnalyses).where(eq(operationAnalyses.operationId, operationId));
  await serverDB.delete(agentOperations).where(eq(agentOperations.id, operationId));
  await serverDB.delete(topics).where(eq(topics.id, topicId));
  await serverDB.delete(agents).where(eq(agents.id, agentId));
  await serverDB.delete(projects).where(eq(projects.id, projectId));
  await serverDB.delete(workspaces).where(inArray(workspaces.id, [workspaceId, otherWorkspaceId]));
  await serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));
});

describe('ProjectSiteModel.findByAcceptanceId', () => {
  it('finds the site created for an acceptance and returns null for an unknown one', async () => {
    const [acceptance] = await serverDB
      .insert(acceptances)
      .values({ subjectId: 'dbcov-residuals-subject', subjectType: 'standalone', userId })
      .returning();

    const sites = new ProjectSiteModel(serverDB);
    const site = await sites.create({
      acceptanceId: acceptance.id,
      name: 'Residuals site',
      origins: ['https://residuals.test'],
      projectId,
    });

    expect(await sites.findByAcceptanceId(acceptance.id)).toEqual(
      expect.objectContaining({ id: site.id, name: 'Residuals site' }),
    );
    expect(await sites.findByAcceptanceId('00000000-0000-4000-8000-000000000000')).toBeNull();
  });
});

describe('DeviceExecGrantModel.findById', () => {
  it('reads a grant of its own workspace and returns undefined for anything else', async () => {
    const model = new DeviceExecGrantModel(serverDB, workspaceId);
    const grant = await model.grant({
      deviceId: 'dev-dbcov',
      grantedBy: userId,
      granteeId: otherUserId,
    });

    expect((await model.findById(grant.id))?.id).toBe(grant.id);
    expect(await model.findById('00000000-0000-4000-8000-000000000000')).toBeUndefined();

    const otherWorkspace = new DeviceExecGrantModel(serverDB, otherWorkspaceId);
    expect(await otherWorkspace.findById(grant.id)).toBeUndefined();
  });
});

describe('OperationAnalysisModel residual branches', () => {
  const model = () => new OperationAnalysisModel(serverDB, userId);

  it('writes nulls when a classification omits intent and metadata', async () => {
    const result: OperationClassificationResult = {
      category: 'coding',
      model: 'model-a',
      provider: 'provider-a',
      taxonomyVersion: 't1',
    };

    await model().saveClassification({ operationId, result, topicId });

    expect(await model().findByOperationId(operationId)).toMatchObject({
      category: 'coding',
      intent: null,
      metadata: null,
    });
  });

  it('copies the agent scope onto the analysis row', async () => {
    const written = await model().saveFeedback({ agentId, feedback: feedback(), operationId });

    expect(written).toMatchObject({ agentId });
  });

  it('returns null when clearing a review for an operation without an analysis row', async () => {
    expect(
      await OperationAnalysisModel.setReview(serverDB, {
        operationId: 'op_dbcov_residuals_missing',
        review: null,
        source: 'human',
      }),
    ).toBeNull();
  });
});
