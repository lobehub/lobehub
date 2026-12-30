// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { agentSkills, agentSkillVersions, globalFiles } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentDocumentModel } from '@/database/models/agentDocuments';
import {
  SKILL_BUNDLE_FILE_TYPE,
  SKILL_INDEX_FILE_TYPE,
  SkillManagementDocumentService,
} from '@/server/services/skillManagement';
import { skillRegistryStorage } from '@/server/services/skillRegistry/storage';

import { agentDocumentRouter } from '../../agentDocument';
import { cleanupTestUser, createTestAgent, createTestContext, createTestUser } from './setup';

let testDB: LobeChatDatabase;
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

// Mock FileService to avoid S3 dependency
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      createGlobalFile: vi.fn().mockResolvedValue({ id: 'mock-global-file-id' }),
      isContentStored: vi.fn().mockResolvedValue(false),
      uploadBuffer: vi.fn().mockResolvedValue({ key: 'mock-key' }),
    };
  }),
}));

describe('agentDocument convert-to-skill integration', () => {
  let serverDB: LobeChatDatabase;
  let agentDocumentModel: AgentDocumentModel;
  let userId: string;

  beforeEach(async () => {
    serverDB = await getTestDB();
    testDB = serverDB;
    userId = await createTestUser(serverDB);
    agentDocumentModel = new AgentDocumentModel(serverDB, userId);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupTestUser(serverDB, userId);
  });

  describe('convertDocumentToSkill', () => {
    it('does not execute frontmatter when converting a document', async () => {
      const executed = vi.fn();
      vi.stubGlobal('__skillFrontmatterExecuted', executed);
      try {
        const caller = agentDocumentRouter.createCaller(createTestContext(userId));
        const agentId = await createTestAgent(serverDB, userId);
        const doc = await agentDocumentModel.create(
          agentId,
          'untrusted-document',
          `---js
(() => { globalThis.__skillFrontmatterExecuted(); throw new Error('Executed frontmatter'); })()
---
Body`,
        );
        await expect(
          caller.convertDocumentToSkill({
            agentId,
            description: 'Description',
            name: 'untrusted-skill',
            sourceAgentDocumentId: doc!.id,
            title: 'Skill',
          }),
        ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
        expect(executed).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('should create a registry skill from the document and move the document out of the tree', async () => {
      // Registry packages land in object storage; record the zip like the upload would.
      vi.spyOn(skillRegistryStorage, 'storeZip').mockImplementation(async (_owner, hash, bytes) => {
        await serverDB
          .insert(globalFiles)
          .values({
            creator: userId,
            fileType: 'application/zip',
            hashId: hash,
            size: bytes.length,
            url: `skills/zip/${hash}.zip`,
          })
          .onConflictDoNothing();
      });
      const caller = agentDocumentRouter.createCaller(createTestContext(userId));
      const agentId = await createTestAgent(serverDB, userId);

      const doc = await caller.createDocument({
        agentId,
        content: '# Weekly Report\n\nSummarize the week.',
        title: 'Weekly Report',
      });

      const sourceAgentDocumentId = doc!.id;

      const skill = await caller.convertDocumentToSkill({
        agentId,
        description: 'Generate the weekly report.',
        name: 'weekly-report',
        sourceAgentDocumentId,
        title: 'Weekly Report',
      });

      expect(skill.name).toBe('weekly-report');
      expect(skill.store).toBe('registry');
      expect(skill.content).toContain('name: weekly-report');
      expect(skill.content).toContain('description: Generate the weekly report.');
      expect(skill.content).toContain('Summarize the week.');

      // The skill is the agent's own registry skill, not an agent-document bundle.
      const [row] = await serverDB
        .select()
        .from(agentSkills)
        .where(eq(agentSkills.id, skill.bundle.agentDocumentId));
      expect(row).toMatchObject({
        identifier: 'agent-skills:weekly-report',
        latestVersion: 1,
        name: 'weekly-report',
        ownerAgentId: agentId,
      });
      const [version] = await serverDB
        .select()
        .from(agentSkillVersions)
        .where(eq(agentSkillVersions.skillId, row.id));
      expect(version.note).toBe(`Converted from agent document ${sourceAgentDocumentId}`);
      expect(version.origin).toEqual({ agentId, kind: 'editor' });

      // The source document leaves the tree (recycle bin), marked converted.
      expect(await agentDocumentModel.findById(sourceAgentDocumentId)).toBeUndefined();
      const sourceRow = await agentDocumentModel.findById(sourceAgentDocumentId, {
        includeDeleted: true,
      });
      expect(sourceRow?.fileType).not.toBe(SKILL_INDEX_FILE_TYPE);
      expect(sourceRow?.deletedAt).toBeInstanceOf(Date);
      expect(sourceRow?.metadata).toMatchObject({
        agentSignal: { convertedToSkillId: row.id, hintIsSkill: false },
      });
      const listed = await caller.listDocuments({ agentId });
      expect(listed.map((item: { id: string }) => item.id)).not.toContain(sourceAgentDocumentId);
      const bundles = (await agentDocumentModel.findByAgent(agentId)).filter(
        (item) => item.fileType === SKILL_BUNDLE_FILE_TYPE,
      );
      expect(bundles).toHaveLength(0);
    });

    it('should surface NOT_FOUND when the source document does not exist', async () => {
      const caller = agentDocumentRouter.createCaller(createTestContext(userId));
      const agentId = await createTestAgent(serverDB, userId);

      await expect(
        caller.convertDocumentToSkill({
          agentId,
          description: 'desc',
          name: 'missing-doc',
          sourceAgentDocumentId: '00000000-0000-0000-0000-000000000000',
          title: 'Missing',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('should surface BAD_REQUEST for an invalid skill name', async () => {
      const caller = agentDocumentRouter.createCaller(createTestContext(userId));
      const agentId = await createTestAgent(serverDB, userId);

      const doc = await caller.createDocument({
        agentId,
        content: '# Doc\n\nBody.',
        title: 'Doc',
      });

      await expect(
        caller.convertDocumentToSkill({
          agentId,
          description: 'desc',
          name: 'Bad Name',
          sourceAgentDocumentId: doc!.id,
          title: 'Doc',
        }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it('should reject converting an existing managed skill index', async () => {
      const caller = agentDocumentRouter.createCaller(createTestContext(userId));
      const agentId = await createTestAgent(serverDB, userId);

      // A legacy agent-document skill (written before the skill registry).
      const skill = await new SkillManagementDocumentService(serverDB, userId).createSkill({
        agentId,
        bodyMarkdown: 'Body.',
        description: 'An existing skill.',
        name: 'existing-skill',
        title: 'Existing Skill',
      });

      // A managed skill index is not a document to convert.
      await expect(
        caller.convertDocumentToSkill({
          agentId,
          description: 'desc',
          name: 'another-skill',
          sourceAgentDocumentId: skill.index.agentDocumentId,
          title: 'Another Skill',
        }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });
  });

  describe('generateSkillMeta', () => {
    it('should surface NOT_FOUND when the source document does not exist', async () => {
      const caller = agentDocumentRouter.createCaller(createTestContext(userId));
      const agentId = await createTestAgent(serverDB, userId);

      await expect(
        caller.generateSkillMeta({
          agentId,
          sourceAgentDocumentId: '00000000-0000-0000-0000-000000000000',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('should reject generating meta for an existing managed skill', async () => {
      const caller = agentDocumentRouter.createCaller(createTestContext(userId));
      const agentId = await createTestAgent(serverDB, userId);

      const skill = await new SkillManagementDocumentService(serverDB, userId).createSkill({
        agentId,
        bodyMarkdown: 'Body.',
        description: 'An existing skill.',
        name: 'existing-skill',
        title: 'Existing Skill',
      });

      // Shares the convert guard: managed skill rows are not convertible, so
      // meta generation must reject before reaching the model.
      await expect(
        caller.generateSkillMeta({
          agentId,
          sourceAgentDocumentId: skill.index.agentDocumentId,
        }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });
  });
});
