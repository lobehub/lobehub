// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { agentSkills, globalFiles, users, workspaces } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SkillImporter } from './importer';

const mocks = vi.hoisted(() => ({ parseZipPackage: vi.fn() }));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    downloadFileToLocal = async () => ({ cleanup: async () => {}, filePath: '/tmp/skill.zip' });
  },
}));
vi.mock('./parser', () => ({
  SkillParser: class {
    parseZipPackage = mocks.parseZipPackage;
  },
}));
vi.mock(import('node:fs/promises'), async (importOriginal) => ({
  ...(await importOriginal()),
  readFile: vi.fn().mockResolvedValue(Buffer.from('zip')),
}));

const pkg = (content: string, zipHash?: string) => ({
  content,
  manifest: { description: `About ${content}`, name: 'Quota Check' },
  resources: new Map(),
  zipHash,
});

describe('SkillImporter.importFromZip over an installed skill of the same name', () => {
  let db: LobeChatDatabase;
  let userId: string;
  let importer: SkillImporter;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = await getTestDB();
    userId = `zip-overwrite-${Date.now()}`;
    await db.insert(users).values({ id: userId });
    importer = new SkillImporter(db, userId);
  });

  afterEach(async () => {
    await db.delete(users).where(eq(users.id, userId));
    await db.delete(globalFiles);
  });

  it('is a conflict until the caller confirms, and leaves the installed skill alone', async () => {
    mocks.parseZipPackage.mockResolvedValue(pkg('v1'));
    const { skill: installed } = await importer.importFromZip({ zipFileId: 'f1' });
    mocks.parseZipPackage.mockResolvedValue(pkg('v2'));

    await expect(importer.importFromZip({ zipFileId: 'f2' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    const row = await db.query.agentSkills.findFirst({ where: eq(agentSkills.id, installed.id) });
    expect(row?.content).toBe('v1');
  });

  it('replaces the installed skill in place once confirmed', async () => {
    mocks.parseZipPackage.mockResolvedValue(pkg('v1'));
    const { skill: installed } = await importer.importFromZip({ zipFileId: 'f1' });
    mocks.parseZipPackage.mockResolvedValue(pkg('v2'));

    const result = await importer.importFromZip({ overwrite: true, zipFileId: 'f2' });

    expect(result.status).toBe('updated');
    // Same row and identifier: agents that enabled the skill keep it.
    expect(result.skill.id).toBe(installed.id);
    expect(result.skill.identifier).toBe(installed.identifier);
    expect(result.skill.content).toBe('v2');
    expect(result.skill.description).toBe('About v2');
    const rows = await db.query.agentSkills.findMany({ where: eq(agentSkills.userId, userId) });
    expect(rows).toHaveLength(1);
  });

  it('reports an identical package as unchanged without asking to replace it', async () => {
    const zipHash = `hash-${userId}`;
    await db
      .insert(globalFiles)
      .values({ creator: userId, fileType: 'application/zip', hashId: zipHash, size: 1, url: 'z' });
    mocks.parseZipPackage.mockResolvedValue(pkg('v1', zipHash));

    const first = await importer.importFromZip({ zipFileId: 'f1' });
    const second = await importer.importFromZip({ zipFileId: 'f1' });

    expect(first.status).toBe('created');
    expect(second).toMatchObject({ skill: { id: first.skill.id }, status: 'unchanged' });
  });

  it('refuses up front when a workspace member could not replace a teammate’s skill', async () => {
    const teammate = `${userId}-mate`;
    await db.insert(users).values({ id: teammate });
    const [ws] = await db
      .insert(workspaces)
      .values({ name: 'WS', primaryOwnerId: teammate, slug: `ws-${userId}` })
      .returning();
    mocks.parseZipPackage.mockResolvedValue(pkg('v1'));
    await new SkillImporter(db, teammate, ws.id).importFromZip({ zipFileId: 'f1' });
    mocks.parseZipPackage.mockResolvedValue(pkg('v2'));
    const member = new SkillImporter(db, userId, ws.id, { workspaceRole: 'member' });

    // Not CONFLICT: the client must not offer a replacement that would fail.
    await expect(member.importFromZip({ zipFileId: 'f2' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(member.importFromZip({ overwrite: true, zipFileId: 'f2' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    await db.delete(users).where(eq(users.id, teammate));
  });
});
