// @vitest-environment node
import type { RegisterExternalWorkParams } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { works } from '../../../schemas';
import { WorkModel } from '..';
import { cleanupWorkTestData, seedWorkTestData, serverDB, topicId, userId } from './_fixtures';

beforeEach(seedWorkTestData);
afterEach(cleanupWorkTestData);

const pr = (identifier: string, toolCallId: string): RegisterExternalWorkParams => ({
  changeType: 'created',
  identifier,
  patchFields: ['identifier', 'title', 'status'],
  resourceId: identifier,
  resourceType: 'github_pull_request',
  status: 'open',
  title: `PR ${identifier || '(unknown)'}`,
  toolCallId,
  toolIdentifier: 'claude-code',
  toolName: 'Bash',
  topicId,
});

describe('WorkModel.listTopicPullRequests · empty resource id', () => {
  it('skips a pull-request Work registered with an empty resource id', async () => {
    const model = new WorkModel(serverDB, userId);
    await model.registerExternal(pr('lobehub/lobehub#77', 'call-pr-77'));
    // Not NULL, so the SQL scope keeps it, but it names no pull request.
    await model.registerExternal(pr('', 'call-pr-empty'));

    const [blank] = await serverDB
      .select({ id: works.id })
      .from(works)
      .where(and(eq(works.userId, userId), eq(works.resourceId, '')));
    expect(blank).toBeDefined();

    const items = await model.listTopicPullRequests(topicId);
    expect(items.map((item) => [item.identifier, item.number, item.repoFullName])).toEqual([
      ['lobehub/lobehub#77', 77, 'lobehub/lobehub'],
    ]);
  });
});
