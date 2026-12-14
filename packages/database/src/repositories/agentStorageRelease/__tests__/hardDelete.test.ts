// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { deleteTestUsers } from '../../../core/testCleanup';
import { AgentModel } from '../../../models/agent';
import { FileModel } from '../../../models/file';
import { TopicModel } from '../../../models/topic';
import {
  agentDocuments,
  agents,
  agentShares,
  chatGroups,
  chatGroupsAgents,
  documents,
  files,
  globalFiles,
  messagePlugins,
  messages,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AgentGroupRepository } from '../../agentGroup';
import { ProjectRepository } from '../../project';
import { ProjectCoordinatorRepository } from '../../projectCoordinator';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'agent-hard-delete-user';

let agentModel: AgentModel;
let fileModel: FileModel;

beforeEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.delete(globalFiles);
  await serverDB.insert(users).values({ id: userId });
  agentModel = new AgentModel(serverDB, userId);
  fileModel = new FileModel(serverDB, userId);
});

afterEach(async () => {
  await deleteTestUsers(serverDB);
  await serverDB.delete(globalFiles);
});

/** A stored object: its global row plus the user's file row pointing at it. */
const addFile = async (
  id: string,
  params: { metadata?: Record<string, unknown>; source?: FileSource } = {},
) => {
  await serverDB.insert(globalFiles).values({
    creator: userId,
    fileType: 'image/png',
    hashId: `hash-${id}`,
    size: 100,
    url: `files/${id}.png`,
  });
  await serverDB.insert(files).values({
    fileHash: `hash-${id}`,
    fileType: 'image/png',
    id,
    metadata: params.metadata,
    name: `${id}.png`,
    size: 100,
    source: params.source,
    url: `files/${id}.png`,
    userId,
  });
};

/** An agent document whose original upload is `fileId`. */
const addAgentDocument = async (agentId: string, fileId: string) => {
  await addFile(fileId, { source: FileSource.AgentDocument });
  const [document] = await serverDB
    .insert(documents)
    .values({
      fileId,
      fileType: 'image/png',
      filename: `${fileId}.png`,
      source: `agent-document://${agentId}/${fileId}.png`,
      sourceType: 'file',
      totalCharCount: 0,
      totalLineCount: 0,
      userId,
    })
    .returning();
  await serverDB.insert(agentDocuments).values({ agentId, documentId: document.id, userId });
};

/** A file a visitor uploaded through the agent's public share. */
const addShareUpload = async (agentId: string, fileId: string) => {
  const [share] = await serverDB
    .insert(agentShares)
    .values({ agentId, visibility: 'link' })
    .returning();
  await addFile(fileId, {
    metadata: { agentShare: { shareId: share.id, visitorUserId: 'visitor' } },
  });
};

/** A tool message in the agent's topic whose result echoed an uploaded image. */
const addToolResultImage = async (agentId: string, fileId: string) => {
  await addFile(fileId, { source: FileSource.ToolResult });
  const topic = await new TopicModel(serverDB, userId).create({ agentId, title: 't' });
  const messageId = `msg-${fileId}`;
  await serverDB.insert(messages).values({
    agentId,
    content: 'read image',
    id: messageId,
    role: 'tool',
    topicId: topic.id,
    userId,
  });
  await serverDB.insert(messagePlugins).values({
    apiName: 'Read',
    id: messageId,
    identifier: 'claude-code',
    state: { images: [{ fileId, mediaType: 'image/png', url: 'u' }] },
    toolCallId: `call-${messageId}`,
    userId,
  });
};

const remainingFileIds = async (ids: string[]) =>
  (await serverDB.select({ id: files.id }).from(files).where(inArray(files.id, ids)))
    .map((row) => row.id)
    .sort();

const releasedUrls = (released: { url: string }[]) => released.map((file) => file.url).sort();

/** A virtual member a group owns, plus the group and its junction row. */
const addGroupWithOwnedMember = async (groupId: string, memberId: string) => {
  await serverDB.insert(chatGroups).values({ id: groupId, title: groupId, userId });
  await serverDB.insert(agents).values({ id: memberId, title: memberId, userId, virtual: true });
  await serverDB
    .insert(chatGroupsAgents)
    .values({ agentId: memberId, chatGroupId: groupId, userId });
};

describe('agent hard deletes release the storage only the agent held', () => {
  it('AgentModel.delete removes its document uploads, share uploads and tool-result images', async () => {
    const agent = await agentModel.create({ title: 'Writer' });
    await addAgentDocument(agent.id, 'hd-doc');
    await addShareUpload(agent.id, 'hd-share');
    await addToolResultImage(agent.id, 'hd-tool');
    await addFile('hd-library');
    expect(await fileModel.countUsage()).toBe(400);

    const { releasedFiles } = await agentModel.delete(agent.id);

    expect(await remainingFileIds(['hd-doc', 'hd-share', 'hd-tool', 'hd-library'])).toEqual([
      'hd-library',
    ]);
    expect(await fileModel.countUsage()).toBe(100);
    expect(releasedUrls(releasedFiles)).toEqual([
      'files/hd-doc.png',
      'files/hd-share.png',
      'files/hd-tool.png',
    ]);
  });

  it('AgentModel.batchDelete releases the storage of the virtual agents it deletes', async () => {
    const agent = await agentModel.create({ title: 'Eval case', virtual: true });
    await addAgentDocument(agent.id, 'batch-doc');
    await addToolResultImage(agent.id, 'batch-tool');

    const { releasedFiles } = await agentModel.batchDelete([agent.id]);

    expect(await remainingFileIds(['batch-doc', 'batch-tool'])).toEqual([]);
    expect(releasedUrls(releasedFiles)).toEqual(['files/batch-doc.png', 'files/batch-tool.png']);
  });

  it('AgentGroupRepository.deleteGroup releases owned members only', async () => {
    await addGroupWithOwnedMember('hd-group', 'hd-owned');
    await addAgentDocument('hd-owned', 'group-owned-doc');
    const referenced = await agentModel.create({ title: 'Referenced' });
    await serverDB
      .insert(chatGroupsAgents)
      .values({ agentId: referenced.id, chatGroupId: 'hd-group', userId });
    await addAgentDocument(referenced.id, 'group-referenced-doc');

    const { releasedFiles } = await new AgentGroupRepository(serverDB, userId).deleteGroup(
      'hd-group',
    );

    expect(await remainingFileIds(['group-owned-doc', 'group-referenced-doc'])).toEqual([
      'group-referenced-doc',
    ]);
    expect(releasedUrls(releasedFiles)).toEqual(['files/group-owned-doc.png']);
  });

  it('AgentGroupRepository.deleteAllGroups releases every owned member', async () => {
    await addGroupWithOwnedMember('hd-group-a', 'hd-owned-a');
    await addShareUpload('hd-owned-a', 'all-groups-share');

    const { releasedFiles } = await new AgentGroupRepository(serverDB, userId).deleteAllGroups();

    expect(await remainingFileIds(['all-groups-share'])).toEqual([]);
    expect(releasedUrls(releasedFiles)).toEqual(['files/all-groups-share.png']);
  });

  it('AgentGroupRepository.removeAgentsFromGroup releases the virtual members it deletes', async () => {
    await addGroupWithOwnedMember('hd-roster', 'hd-roster-member');
    await addToolResultImage('hd-roster-member', 'roster-tool');

    const { releasedFiles } = await new AgentGroupRepository(
      serverDB,
      userId,
    ).removeAgentsFromGroup('hd-roster', ['hd-roster-member']);

    expect(await remainingFileIds(['roster-tool'])).toEqual([]);
    expect(releasedUrls(releasedFiles)).toEqual(['files/roster-tool.png']);
  });

  it('ProjectRepository.delete releases the retired coordinator', async () => {
    const coordinator = await agentModel.create({ title: 'Coordinator', virtual: true });
    const projectRepo = new ProjectRepository(serverDB, userId);
    const project = await projectRepo.create({
      coordinatorAgentId: coordinator.id,
      identifier: 'HDDEL',
      name: 'Retired',
    });
    await addAgentDocument(coordinator.id, 'project-coordinator-doc');

    const deleted = await projectRepo.delete(project.id);

    expect(deleted?.project?.id).toBe(project.id);
    expect(await remainingFileIds(['project-coordinator-doc'])).toEqual([]);
    expect(releasedUrls(deleted!.releasedFiles)).toEqual(['files/project-coordinator-doc.png']);
  });

  it('ProjectCoordinatorRepository.replaceCoordinator releases what the coordinator alone kept', async () => {
    const coordinator = await agentModel.create({ title: 'Coordinator', virtual: true });
    const lead = await agentModel.create({ title: 'Lead' });
    const project = await new ProjectRepository(serverDB, userId).create({
      coordinatorAgentId: coordinator.id,
      identifier: 'HDREP',
      name: 'Handover',
    });
    // Documents move to the successor; the share and its visitor uploads do not.
    await addAgentDocument(coordinator.id, 'handover-doc');
    await addShareUpload(coordinator.id, 'handover-share');

    const replaced = await new ProjectCoordinatorRepository(serverDB, userId).replaceCoordinator(
      project.id,
      lead.id,
    );

    expect(replaced?.project.coordinatorAgentId).toBe(lead.id);
    expect(await remainingFileIds(['handover-doc', 'handover-share'])).toEqual(['handover-doc']);
    expect(releasedUrls(replaced!.releasedFiles)).toEqual(['files/handover-share.png']);
  });
});
