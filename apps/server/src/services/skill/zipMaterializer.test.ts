// @vitest-environment node
import { eq } from 'drizzle-orm';
import { sha256 } from 'js-sha256';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agents, agentSkills, agentSkillVersions, globalFiles, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { unpackSkillArchive } from '../userSkill/archive';
import { ensureSkillZip, resolveSkillZipUrl } from './zipMaterializer';
import * as zipStorage from './zipStorage';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'skill-zip-materializer-user';
const agentId = 'skill-zip-materializer-agent';

let storedZips: Map<string, Uint8Array>;
let storedBlobs: Map<string, Uint8Array>;

beforeEach(async () => {
  await serverDB.insert(users).values({ id: userId }).onConflictDoNothing();
  await serverDB.insert(agents).values({ id: agentId, userId, visibility: 'private' });
  storedZips = new Map();
  storedBlobs = new Map();

  vi.spyOn(zipStorage, 'storeSkillZip').mockImplementation(async (_owner, hash, bytes) => {
    const key = `skills/zip/${hash}.zip`;
    storedZips.set(key, bytes);
    await serverDB
      .insert(globalFiles)
      .values({
        creator: userId,
        fileType: 'application/zip',
        hashId: hash,
        size: bytes.length,
        url: key,
      })
      .onConflictDoNothing();
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
});

const seedBlob = async (text: string) => {
  const bytes = new TextEncoder().encode(text);
  const fileHash = sha256(bytes);
  const url = `skills/source_files/blobs/${fileHash}`;
  storedBlobs.set(url, bytes);
  await serverDB
    .insert(globalFiles)
    .values({
      creator: userId,
      fileType: 'text/plain',
      hashId: fileHash,
      size: bytes.length,
      url,
    })
    .onConflictDoNothing();
  return { fileHash, size: bytes.length, url };
};

const createFileServiceMock = () => {
  const getFileByteArray = vi.fn(async (url: string) => {
    const bytes = storedBlobs.get(url) ?? storedZips.get(url);
    if (!bytes) throw new Error(`missing ${url}`);
    return bytes;
  });
  const getFileByteArrayByHash = vi.fn(async (hash: string) => {
    const url = `skills/source_files/blobs/${hash}`;
    const bytes = storedBlobs.get(url);
    if (!bytes) throw new Error(`missing hash ${hash}`);
    return bytes;
  });
  const findUrlsByHashes = vi.fn(async (hashes: string[]) => {
    const map = new Map<string, string>();
    for (const hash of hashes) {
      const url = `skills/source_files/blobs/${hash}`;
      if (storedBlobs.has(url)) map.set(hash, url);
    }
    return map;
  });
  const getFullFileUrl = vi.fn(async (url?: string | null) =>
    url ? `https://cdn.example.com/${url}` : '',
  );
  return { findUrlsByHashes, getFileByteArray, getFileByteArrayByHash, getFullFileUrl };
};

const insertSkill = async (params: {
  content?: string | null;
  id?: string;
  latestVersion?: number | null;
  resources?: Record<string, { fileHash: string; size: number }>;
  zipFileHash?: string | null;
}) => {
  const id = params.id ?? `skl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const [skill] = await serverDB
    .insert(agentSkills)
    .values({
      content: params.content ?? 'Run `scripts/run.py`.',
      description: 'Demo skill',
      id,
      identifier: `agent-skills:demo-${id}`,
      latestVersion: params.latestVersion ?? 1,
      manifest: { description: 'Demo skill', name: 'demo-skill' },
      name: 'demo-skill',
      ownerAgentId: agentId,
      resources: params.resources ?? {},
      source: 'user',
      userId,
      visibility: 'private',
      zipFileHash: params.zipFileHash ?? null,
    })
    .returning();

  if (skill.latestVersion != null) {
    await serverDB.insert(agentSkillVersions).values({
      content: skill.content ?? '',
      manifest: skill.manifest,
      resources: skill.resources ?? {},
      skillId: skill.id,
      userId,
      version: skill.latestVersion,
      zipFileHash: skill.zipFileHash,
    });
  }
  return skill;
};

describe('zipMaterializer', () => {
  it('returns an existing zip without rebuilding or uploading', async () => {
    await serverDB.insert(globalFiles).values({
      creator: userId,
      fileType: 'application/zip',
      hashId: 'existing-zip-hash',
      size: 123,
      url: 'skills/zip/existing-zip-hash.zip',
    });
    const skill = await insertSkill({ zipFileHash: 'existing-zip-hash' });
    const fileService = createFileServiceMock();

    const resolved = await resolveSkillZipUrl({ db: serverDB, fileService, userId }, skill);

    expect(resolved).toEqual({
      fullUrl: 'https://cdn.example.com/skills/zip/existing-zip-hash.zip',
      zipHash: 'existing-zip-hash',
    });
    expect(zipStorage.storeSkillZip).not.toHaveBeenCalled();
    expect(fileService.findUrlsByHashes).not.toHaveBeenCalled();
  });

  it('lazily builds the zip from content-addressed blobs and backfills skill + version rows', async () => {
    const script = await seedBlob('print("hello")');
    const doc = await seedBlob('# Guide');
    const skill = await insertSkill({
      resources: {
        'references/guide.md': { fileHash: doc.fileHash, size: doc.size },
        'scripts/run.py': { fileHash: script.fileHash, size: script.size },
      },
      zipFileHash: null,
    });
    const fileService = createFileServiceMock();

    const resolved = await resolveSkillZipUrl({ db: serverDB, fileService, userId }, skill);

    expect(resolved).toBeDefined();
    expect(resolved!.fullUrl).toBe(`https://cdn.example.com/skills/zip/${resolved!.zipHash}.zip`);
    expect(fileService.findUrlsByHashes).toHaveBeenCalledTimes(1);
    expect(zipStorage.storeSkillZip).toHaveBeenCalledTimes(1);

    // Verify the unpacked archive holds SKILL.md and both files.
    const zipBytes = storedZips.get(`skills/zip/${resolved!.zipHash}.zip`)!;
    const unpacked = unpackSkillArchive(zipBytes);
    expect(unpacked.content).toContain('Run `scripts/run.py`.');
    expect(unpacked.files).toEqual([
      { content: '# Guide', path: 'references/guide.md', size: doc.size },
      { content: 'print("hello")', path: 'scripts/run.py', size: script.size },
    ]);

    // Verify DB backfill on both agent_skills and agent_skill_versions.
    const [updatedSkill] = await serverDB
      .select()
      .from(agentSkills)
      .where(eq(agentSkills.id, skill.id));
    const [updatedVersion] = await serverDB
      .select()
      .from(agentSkillVersions)
      .where(eq(agentSkillVersions.skillId, skill.id));
    expect(updatedSkill.zipFileHash).toBe(resolved!.zipHash);
    expect(updatedVersion.zipFileHash).toBe(resolved!.zipHash);
  });

  it('coalesces concurrent builds of the same skill package into one pack and upload', async () => {
    const script = await seedBlob('print("concurrent")');
    const skill = await insertSkill({
      resources: { 'scripts/run.py': { fileHash: script.fileHash, size: script.size } },
      zipFileHash: null,
    });
    const fileService = createFileServiceMock();
    // Add a small delay so both calls overlap in flight.
    fileService.getFileByteArray.mockImplementation(async (url: string) => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return storedBlobs.get(url)!;
    });

    const [a, b] = await Promise.all([
      ensureSkillZip({ db: serverDB, fileService, userId }, skill),
      ensureSkillZip({ db: serverDB, fileService, userId }, skill),
    ]);

    expect(a).toEqual(b);
    expect(zipStorage.storeSkillZip).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite agent_skills.zip_file_hash if a newer version published mid-build', async () => {
    const script = await seedBlob('print("v1")');
    const skill = await insertSkill({
      latestVersion: 1,
      resources: { 'scripts/run.py': { fileHash: script.fileHash, size: script.size } },
      zipFileHash: null,
    });
    const fileService = createFileServiceMock();
    fileService.getFileByteArray.mockImplementation(async (url: string) => {
      // Simulate v2 publishing while v1's lazy zip is still being read.
      await serverDB
        .update(agentSkills)
        .set({ content: 'v2 body', latestVersion: 2, zipFileHash: null })
        .where(eq(agentSkills.id, skill.id));
      return storedBlobs.get(url)!;
    });

    const resolved = await ensureSkillZip({ db: serverDB, fileService, userId }, skill);
    expect(resolved).toBeDefined();

    // v2 row on agent_skills must NOT be overwritten with v1's zip hash.
    const [latestSkill] = await serverDB
      .select()
      .from(agentSkills)
      .where(eq(agentSkills.id, skill.id));
    expect(latestSkill.latestVersion).toBe(2);
    expect(latestSkill.zipFileHash).toBeNull();

    // v1's version row still receives its cached zip hash.
    const [v1Row] = await serverDB
      .select()
      .from(agentSkillVersions)
      .where(eq(agentSkillVersions.skillId, skill.id));
    expect(v1Row.zipFileHash).toBe(resolved!.zipHash);
  });

  it('does not backfill either skill or version row when the same version is revised in place mid-build', async () => {
    const oldScript = await seedBlob('print("v1-draft")');
    const revisedScript = await seedBlob('print("v1-revised")');
    const skill = await insertSkill({
      latestVersion: 1,
      resources: { 'scripts/run.py': { fileHash: oldScript.fileHash, size: oldScript.size } },
      zipFileHash: null,
    });
    const revisedResources = {
      'scripts/run.py': { fileHash: revisedScript.fileHash, size: revisedScript.size },
    };
    const fileService = createFileServiceMock();
    fileService.getFileByteArray.mockImplementation(async (url: string) => {
      // Simulate same-operation in-place revision: latestVersion stays 1, zipFileHash stays null.
      await serverDB
        .update(agentSkills)
        .set({ content: 'revised body', resources: revisedResources, zipFileHash: null })
        .where(eq(agentSkills.id, skill.id));
      await serverDB
        .update(agentSkillVersions)
        .set({ content: 'revised body', resources: revisedResources, zipFileHash: null })
        .where(eq(agentSkillVersions.skillId, skill.id));
      return storedBlobs.get(url)!;
    });

    const resolved = await ensureSkillZip({ db: serverDB, fileService, userId }, skill);
    expect(resolved).toBeDefined();

    // Neither row may receive the stale archive hash from before the in-place revision.
    const [latestSkill] = await serverDB
      .select()
      .from(agentSkills)
      .where(eq(agentSkills.id, skill.id));
    const [v1Row] = await serverDB
      .select()
      .from(agentSkillVersions)
      .where(eq(agentSkillVersions.skillId, skill.id));
    expect(latestSkill.zipFileHash).toBeNull();
    expect(v1Row.zipFileHash).toBeNull();
  });

  it('returns undefined when the skill has neither content nor resources', async () => {
    const fileService = createFileServiceMock();
    const resolved = await ensureSkillZip(
      { db: serverDB, fileService, userId },
      { content: null, description: '', id: 'empty-skill', name: 'empty', resources: {} },
    );

    expect(resolved).toBeUndefined();
    expect(zipStorage.storeSkillZip).not.toHaveBeenCalled();
  });
});
