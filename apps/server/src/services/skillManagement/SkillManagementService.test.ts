// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { ResourcePermissionModel } from '@/database/models/resourcePermission';
import {
  agentDocuments,
  agents,
  agentSkills,
  agentSkillVersions,
  globalFiles,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { SkillRegistryService } from '../skillRegistry';
import { skillRegistryStorage } from '../skillRegistry/storage';
import { SKILL_BUNDLE_FILE_TYPE } from './constants';
import { SkillManagementDocumentService } from './SkillManagementDocumentService';
import {
  getSkillWriteForbiddenReason,
  SkillManagementService,
  SkillSourceDocumentRemovalError,
} from './SkillManagementService';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'skill-management-service-user';
const SELF_UPDATE_SECTION = String.raw`

## Self-update

- Trigger: a review of a run finds the same problem again.
- Ledger: learnings/LOG.md — symptom, source, occurrences, layer, verification.
- Layer: rule — the criterion is writable but not yet a check.
- Verify: rerun the review on the same diff.`;

const agentId = 'skill-management-service-agent';

beforeEach(async () => {
  await serverDB.insert(users).values({ id: userId }).onConflictDoNothing();
  await serverDB.insert(agents).values({ id: agentId, userId });
  // Registry packages land in object storage; keep the zip row the version references.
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
  // Files beside SKILL.md — including the seeded learnings ledger — are stored by
  // content hash; keep their content inline so reads do not need S3 either.
  vi.spyOn(skillRegistryStorage, 'storeFiles').mockImplementation(async (_owner, _zipHash, files) =>
    Object.fromEntries(
      [...files.entries()].map(([path, buffer]) => [
        path,
        { content: buffer.toString('utf8'), fileHash: `hash-${path}`, size: buffer.length },
      ]),
    ),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
});

const service = () => new SkillManagementService(serverDB, userId);
const legacyService = () => new SkillManagementDocumentService(serverDB, userId);

const createLegacySkill = (name: string, body = 'Legacy body.') =>
  legacyService().createSkill({
    agentId,
    bodyMarkdown: body,
    description: `Legacy ${name}`,
    name,
    title: name,
  });

const createRegistrySkill = (name: string) =>
  service().createSkill({
    agentId,
    bodyMarkdown: 'Registry body.' + SELF_UPDATE_SECTION,
    description: `Registry ${name}`,
    name,
    note: 'Created by Agent Signal.',
    origin: { agentId, kind: 'system' },
    title: name,
  });

const listLegacyBundles = async () =>
  (await new AgentDocumentModel(serverDB, userId).findByAgent(agentId)).filter(
    (doc) => doc.fileType === SKILL_BUNDLE_FILE_TYPE,
  );

describe('SkillManagementService', () => {
  describe('createSkill', () => {
    it('writes a new skill to the registry as the agent’s own skill', async () => {
      const skill = await service().createSkill({
        agentId,
        bodyMarkdown: '## Steps\n\nCheck the diff.' + SELF_UPDATE_SECTION,
        description: 'Review a diff.',
        name: 'code-review',
        note: 'Created by Agent Signal.',
        origin: { agentId, kind: 'system', operationId: 'op-1' },
        title: 'Code Review',
      });

      expect(skill).toMatchObject({
        description: 'Review a diff.',
        name: 'code-review',
        store: 'registry',
        version: 1,
      });
      expect(skill.content).toContain('name: code-review');
      expect(skill.content).toContain('Check the diff.');

      const [row] = await serverDB
        .select()
        .from(agentSkills)
        .where(eq(agentSkills.id, skill.bundle.agentDocumentId));
      expect(row).toMatchObject({
        identifier: 'agent-skills:code-review',
        latestVersion: 1,
        ownerAgentId: agentId,
      });
      const [version] = await serverDB
        .select()
        .from(agentSkillVersions)
        .where(eq(agentSkillVersions.skillId, row.id));
      expect(version).toMatchObject({
        note: 'Created by Agent Signal.',
        origin: { agentId, kind: 'system', operationId: 'op-1' },
        version: 1,
      });
      expect(await listLegacyBundles()).toHaveLength(0);
    });

    it('seeds the update ledger and refuses a body without a self-update section', async () => {
      const skill = await service().createSkill({
        agentId,
        bodyMarkdown: '## Steps\n\nCheck the diff.' + SELF_UPDATE_SECTION,
        description: 'Review a diff.',
        name: 'ledger-skill',
        note: 'Created by Agent Signal.',
        origin: { agentId, kind: 'system' },
        title: 'Ledger skill',
      });

      const [row] = await serverDB
        .select()
        .from(agentSkills)
        .where(eq(agentSkills.id, skill.bundle.agentDocumentId));
      expect(Object.keys(row.resources ?? {})).toContain('learnings/LOG.md');

      await expect(
        service().createSkill({
          agentId,
          bodyMarkdown: '## Steps\n\nNo hook here.',
          description: 'Review a diff.',
          name: 'no-hook',
          note: 'Created by Agent Signal.',
          origin: { agentId, kind: 'system' },
          title: 'No hook',
        }),
      ).rejects.toThrow('## Self-update');
      expect(await serverDB.select().from(agentSkills)).toHaveLength(1);
    });

    it('treats a name already used by a legacy skill as taken', async () => {
      await createLegacySkill('weekly-report');

      await expect(createRegistrySkill('weekly-report')).rejects.toThrow('Skill already exists');
      expect(await serverDB.select().from(agentSkills)).toHaveLength(0);
    });

    it('creates from a hinted document and moves the document to the recycle bin, marked converted', async () => {
      const source = await new AgentDocumentModel(serverDB, userId).create(
        agentId,
        'release-checklist.md',
        'Run the release checklist.',
        {
          metadata: {
            agentSignal: { hintIsSkill: true, hintedByTool: 'lobe-agent-documents.createDocument' },
          },
        },
      );

      const skill = await service().createSkill({
        agentId,
        bodyMarkdown: 'Run the release checklist.',
        description: 'Release checklist.',
        name: 'release-checklist',
        sourceAgentDocumentId: source!.id,
        title: 'Release checklist',
      });

      expect(skill.store).toBe('registry');
      // Lets the client drop the trashed document's editor caches.
      expect(skill.sourceDocumentId).toBe(source!.documentId);
      const [version] = await serverDB
        .select()
        .from(agentSkillVersions)
        .where(eq(agentSkillVersions.skillId, skill.bundle.agentDocumentId));
      expect(version.note).toBe(`Converted from agent document ${source!.id}`);
      expect(version.origin).toEqual({ kind: 'system' });

      const model = new AgentDocumentModel(serverDB, userId);
      // Gone from the tree, like the legacy conversion that turned it into SKILL.md ...
      expect(await model.findById(source!.id)).toBeUndefined();
      // ... but restorable from the recycle bin, and traceable to the skill.
      const trashed = await model.findById(source!.id, { includeDeleted: true });
      expect(trashed?.deletedAt).toBeInstanceOf(Date);
      expect(trashed?.deleteReason).toBe(`Converted to skill ${skill.bundle.agentDocumentId}`);
      expect(trashed?.content).toBe('Run the release checklist.');
      expect(trashed?.metadata).toMatchObject({
        agentSignal: {
          convertedToSkillId: skill.bundle.agentDocumentId,
          hintIsSkill: false,
          hintedByTool: 'lobe-agent-documents.createDocument',
        },
      });
      expect(await listLegacyBundles()).toHaveLength(0);
    });

    it('surfaces a failed document removal after the skill was created', async () => {
      const model = new AgentDocumentModel(serverDB, userId);
      const source = await model.create(agentId, 'note.md', 'Body');
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const failing = new SkillManagementService(serverDB, userId, undefined, {
        agentDocumentModel: {
          delete: vi.fn().mockRejectedValue(new Error('db down')),
          findById: (id) => model.findById(id),
          updateDocumentIdentity: (id, params) => model.updateDocumentIdentity(id, params),
        },
      });

      const thrown = await failing
        .createSkill({
          agentId,
          bodyMarkdown: 'Body',
          description: 'd',
          name: 'half-done',
          sourceAgentDocumentId: source!.id,
          title: 'Half done',
        })
        .catch((caught: unknown) => caught);

      expect(thrown).toBeInstanceOf(SkillSourceDocumentRemovalError);
      expect((thrown as Error).message).toContain('Skill "half-done" was created');
      expect((thrown as SkillSourceDocumentRemovalError).skill.store).toBe('registry');
      expect(error).toHaveBeenCalled();
      expect(await serverDB.select().from(agentSkills)).toHaveLength(1);
      expect(await model.findById(source!.id)).toBeDefined();
    });

    it('rejects a source document of another agent before writing', async () => {
      const otherAgent = 'skill-management-service-other-agent';
      await serverDB.insert(agents).values({ id: otherAgent, userId });
      const source = await new AgentDocumentModel(serverDB, userId).create(
        otherAgent,
        'note.md',
        'Body',
      );

      await expect(
        service().createSkill({
          agentId,
          bodyMarkdown: 'Body',
          description: 'd',
          name: 'stolen',
          sourceAgentDocumentId: source!.id,
          title: 'Stolen',
        }),
      ).rejects.toThrow('does not belong to agent');
      expect(await serverDB.select().from(agentSkills)).toHaveLength(0);
    });
  });

  describe('reads', () => {
    it('lists registry and legacy skills together, by name', async () => {
      await createLegacySkill('weekly-report');
      const registry = await createRegistrySkill('code-review');

      const skills = await service().listSkills({ agentId });

      expect(skills.map((skill) => [skill.name, skill.store])).toEqual([
        ['code-review', 'registry'],
        ['weekly-report', 'document'],
      ]);
      expect(skills[0].bundle.agentDocumentId).toBe(registry.bundle.agentDocumentId);
    });

    it('leaves out a legacy skill shadowed by a registry skill of the same name', async () => {
      await createLegacySkill('weekly-report');
      // Written through the registry directly, as the chat skills tool would.
      await new SkillRegistryService(serverDB, userId).createAgentSkill({
        agentId,
        body: 'New body.',
        description: 'Registry weekly report',
        name: 'weekly-report',
      });

      const skills = await service().listSkills({ agentId });

      expect(skills).toHaveLength(1);
      expect(skills[0]).toMatchObject({ name: 'weekly-report', store: 'registry' });
      expect((await service().getSkill({ agentId, name: 'weekly-report' }))?.store).toBe(
        'registry',
      );
    });

    it('gets a skill by registry id, by legacy document id and by name from either store', async () => {
      const legacy = await createLegacySkill('weekly-report');
      const registry = await createRegistrySkill('code-review');

      const byRegistryId = await service().getSkill({
        agentDocumentId: registry.bundle.agentDocumentId,
        agentId,
        includeContent: true,
      });
      expect(byRegistryId).toMatchObject({ name: 'code-review', store: 'registry' });
      expect(byRegistryId?.content).toContain('Registry body.');

      const byLegacyIndexId = await service().getSkill({
        agentDocumentId: legacy.index.agentDocumentId,
        agentId,
      });
      expect(byLegacyIndexId).toMatchObject({ name: 'weekly-report', store: 'document' });

      expect((await service().getSkill({ agentId, name: 'code-review' }))?.store).toBe('registry');
      expect((await service().getSkill({ agentId, name: 'weekly-report' }))?.store).toBe(
        'document',
      );
      expect(await service().getSkill({ agentDocumentId: 'skl_missing', agentId })).toBeUndefined();
    });

    it('snapshots a registry skill and changes the hash when its content changes', async () => {
      const registry = await createRegistrySkill('code-review');
      const id = registry.bundle.agentDocumentId;

      const before = await service().readSkillTargetSnapshot({ agentDocumentId: id, agentId });
      expect(before).toMatchObject({ agentDocumentId: id, managed: true, writable: true });

      await service().replaceSkillIndex({ agentDocumentId: id, agentId, bodyMarkdown: 'Changed.' });
      const after = await service().readSkillTargetSnapshot({ agentDocumentId: id, agentId });

      expect(after?.contentHash).toMatch(/^sha256:/);
      expect(after?.contentHash).not.toBe(before?.contentHash);
    });
  });

  describe('updates', () => {
    it('publishes a new registry version for a registry skill', async () => {
      const registry = await createRegistrySkill('code-review');

      const updated = await service().replaceSkillIndex({
        agentDocumentId: registry.bundle.agentDocumentId,
        agentId,
        bodyMarkdown: 'Refined body.',
        origin: { agentId, kind: 'system' },
        updateReason: 'Refined by Agent Signal.',
      });

      expect(updated).toMatchObject({ store: 'registry', version: 2 });
      expect(updated?.content).toContain('Refined body.');
      const versions = await serverDB
        .select()
        .from(agentSkillVersions)
        .where(eq(agentSkillVersions.skillId, registry.bundle.agentDocumentId));
      expect(versions.map((version) => [version.version, version.note])).toEqual(
        expect.arrayContaining([
          [1, 'Created by Agent Signal.'],
          [2, 'Refined by Agent Signal.'],
        ]),
      );
      expect(await listLegacyBundles()).toHaveLength(0);
    });

    it('rewrites a legacy skill in place, without creating a registry skill', async () => {
      const legacy = await createLegacySkill('weekly-report');

      const updated = await service().replaceSkillIndex({
        agentDocumentId: legacy.bundle.agentDocumentId,
        agentId,
        bodyMarkdown: 'Refined legacy body.',
      });

      expect(updated).toMatchObject({ store: 'document' });
      expect(updated?.bundle.agentDocumentId).toBe(legacy.bundle.agentDocumentId);
      const reread = await legacyService().getSkill({
        agentId,
        includeContent: true,
        name: 'weekly-report',
      });
      expect(reread?.content).toContain('Refined legacy body.');
      expect(await serverDB.select().from(agentSkills)).toHaveLength(0);
    });

    it('renames a legacy skill and refuses to rename a registry skill', async () => {
      const legacy = await createLegacySkill('weekly-report');
      const registry = await createRegistrySkill('code-review');

      const renamed = await service().renameSkill({
        agentDocumentId: legacy.bundle.agentDocumentId,
        agentId,
        newName: 'weekly-summary',
      });
      expect(renamed).toMatchObject({ name: 'weekly-summary', store: 'document' });

      await expect(
        service().renameSkill({
          agentDocumentId: registry.bundle.agentDocumentId,
          agentId,
          newName: 'review',
        }),
      ).rejects.toMatchObject({ code: 'INVALID' });
    });
  });

  describe('in a workspace', () => {
    const memberId = 'skill-management-service-member';
    const wsAgent = 'skill-management-service-ws-agent';

    it('refuses registry writes from a member without edit access to the agent', async () => {
      await serverDB.insert(users).values({ id: memberId }).onConflictDoNothing();
      const [ws] = await serverDB
        .insert(workspaces)
        .values({ name: 'skill ws', primaryOwnerId: userId, slug: 'skill-management-ws' })
        .returning();
      await serverDB.insert(workspaceMembers).values([
        { role: 'owner', userId, workspaceId: ws.id },
        { role: 'member', userId: memberId, workspaceId: ws.id },
      ]);
      await serverDB
        .insert(agents)
        .values({ id: wsAgent, userId, visibility: 'public', workspaceId: ws.id });
      // Shared for use only: members may run the agent but not configure it.
      await new ResourcePermissionModel(serverDB, ws.id).setAccessLevel(
        'agent',
        wsAgent,
        'use',
        userId,
      );

      const error = await new SkillManagementService(serverDB, memberId, ws.id)
        .createSkill({
          agentId: wsAgent,
          bodyMarkdown: 'Body' + SELF_UPDATE_SECTION,
          description: 'd',
          name: 'member-skill',
          note: 'Created by Agent Signal.',
          title: 'Member skill',
        })
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({ code: 'FORBIDDEN' });
      expect(getSkillWriteForbiddenReason(error)).toContain('edit access');
      expect(getSkillWriteForbiddenReason(new Error('other'))).toBeUndefined();
      expect(
        await serverDB.select().from(agentDocuments).where(eq(agentDocuments.agentId, wsAgent)),
      ).toHaveLength(0);
    });
  });
});
