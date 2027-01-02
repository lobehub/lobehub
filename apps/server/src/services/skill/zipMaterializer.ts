import type { LobeChatDatabase } from '@lobechat/database';
import { agentSkills, agentSkillVersions } from '@lobechat/database/schemas';
import type { SkillResourceMeta } from '@lobechat/types';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { sha256 } from 'js-sha256';
import pMap from 'p-map';

import { FileModel } from '@/database/models/file';

import { FileService } from '../file';
import { renderSkillIndexContent } from '../skillManagement/frontmatter';
import { packSkillArchive } from '../userSkill/archive';
import { createPackageReader, PACKAGE_READ_CONCURRENCY } from './packageReader';
import { storeSkillZip } from './zipStorage';

export interface SkillZipMaterializeOwner {
  db: LobeChatDatabase;
  fileModel?: Pick<FileModel, 'checkHash'>;
  fileService?: Pick<
    FileService,
    'findUrlsByHashes' | 'getFileByteArray' | 'getFileByteArrayByHash' | 'getFullFileUrl'
  >;
  userId: string;
  workspaceId?: string;
}

export interface MaterializableSkill {
  content?: string | null;
  description?: string | null;
  id: string;
  latestVersion?: number | null;
  name: string;
  resources?: Record<string, SkillResourceMeta> | null;
  zipFileHash?: string | null;
}

export interface ResolvedSkillZip {
  url: string;
  zipHash: string;
}

/** Coalesces concurrent lazy builds of the exact same skill package in this process. */
const inFlightBuilds = new Map<string, Promise<ResolvedSkillZip | undefined>>();

const renderSkillMd = (skill: MaterializableSkill): string => {
  try {
    return renderSkillIndexContent({
      bodyMarkdown: skill.content ?? '',
      description: skill.description ?? '',
      name: skill.name,
    });
  } catch {
    return skill.content ?? '';
  }
};

const buildFlightKey = (
  skill: MaterializableSkill,
  skillMd: string,
  resourceEntries: [string, SkillResourceMeta][],
): string => {
  const tree = [...resourceEntries]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, meta]) => `${path}:${meta.fileHash ?? ''}:${meta.size}`);
  return `${skill.id}:${skill.latestVersion ?? 'none'}:${sha256(JSON.stringify([skillMd, tree]))}`;
};

/**
 * Ensures a skill has a zipped distribution archive in storage, building and
 * caching it lazily from its `SKILL.md` and content-addressed resource blobs
 * when `zipFileHash` is absent (or its `global_files` row was cleared).
 */
export const ensureSkillZip = async (
  owner: SkillZipMaterializeOwner,
  skill: MaterializableSkill,
): Promise<ResolvedSkillZip | undefined> => {
  const fileModel = owner.fileModel ?? new FileModel(owner.db, owner.userId, owner.workspaceId);

  if (skill.zipFileHash) {
    const existing = await fileModel.checkHash(skill.zipFileHash);
    if (existing.isExist && existing.url) {
      return { url: existing.url, zipHash: skill.zipFileHash };
    }
  }

  const resourceEntries = Object.entries(skill.resources ?? {});
  if (!skill.content && resourceEntries.length === 0) return undefined;

  const skillMd = renderSkillMd(skill);
  const flightKey = buildFlightKey(skill, skillMd, resourceEntries);
  const active = inFlightBuilds.get(flightKey);
  if (active) return active;

  const work = (async (): Promise<ResolvedSkillZip | undefined> => {
    const fileService =
      owner.fileService ?? new FileService(owner.db, owner.userId, owner.workspaceId);

    const read = await createPackageReader({
      files: resourceEntries.map(([, meta]) => meta),
      findUrlsByHashes: fileService.findUrlsByHashes
        ? (hashes) => fileService.findUrlsByHashes(hashes)
        : undefined,
      readByHash: (hash) => fileService.getFileByteArrayByHash(hash),
      readByUrl: fileService.getFileByteArray
        ? (url) => fileService.getFileByteArray(url)
        : undefined,
    });
    const entries = await pMap(
      resourceEntries,
      async ([path, meta]) => ({ data: await read(meta), path }),
      { concurrency: PACKAGE_READ_CONCURRENCY },
    );

    const { bytes, hash } = packSkillArchive(skillMd, entries);
    await storeSkillZip(
      { db: owner.db, userId: owner.userId, workspaceId: owner.workspaceId },
      hash,
      bytes,
    );

    const stored = await fileModel.checkHash(hash);
    const url = stored.isExist && stored.url ? stored.url : `skills/zip/${hash}.zip`;

    // Backfill the cache pointer only while the row still matches the exact
    // package snapshot we built (version, content, description and resources),
    // so an in-place same-version revision cannot be overwritten with an
    // obsolete archive.
    try {
      const versionMatch =
        skill.latestVersion == null
          ? isNull(agentSkills.latestVersion)
          : eq(agentSkills.latestVersion, skill.latestVersion);
      const zipMatch = skill.zipFileHash
        ? or(isNull(agentSkills.zipFileHash), eq(agentSkills.zipFileHash, skill.zipFileHash))
        : isNull(agentSkills.zipFileHash);
      const contentMatch =
        skill.content == null
          ? isNull(agentSkills.content)
          : eq(agentSkills.content, skill.content);
      const descriptionMatch =
        typeof skill.description === 'string'
          ? eq(agentSkills.description, skill.description)
          : undefined;
      const resourcesJson = JSON.stringify(skill.resources ?? {});
      const skillResourcesMatch = sql`coalesce(${agentSkills.resources}, '{}'::jsonb) = ${resourcesJson}::jsonb`;

      await owner.db
        .update(agentSkills)
        .set({ zipFileHash: hash })
        .where(
          and(
            eq(agentSkills.id, skill.id),
            versionMatch,
            zipMatch,
            contentMatch,
            descriptionMatch,
            skillResourcesMatch,
          ),
        );

      if (skill.latestVersion != null) {
        const versionZipMatch = skill.zipFileHash
          ? or(
              isNull(agentSkillVersions.zipFileHash),
              eq(agentSkillVersions.zipFileHash, skill.zipFileHash),
            )
          : isNull(agentSkillVersions.zipFileHash);
        const versionDescriptionMatch =
          typeof skill.description === 'string'
            ? sql`coalesce(${agentSkillVersions.manifest} ->> 'description', '') = ${skill.description}`
            : undefined;
        const versionResourcesMatch = sql`coalesce(${agentSkillVersions.resources}, '{}'::jsonb) = ${resourcesJson}::jsonb`;

        await owner.db
          .update(agentSkillVersions)
          .set({ zipFileHash: hash })
          .where(
            and(
              eq(agentSkillVersions.skillId, skill.id),
              eq(agentSkillVersions.version, skill.latestVersion),
              versionZipMatch,
              eq(agentSkillVersions.content, skill.content ?? ''),
              versionDescriptionMatch,
              versionResourcesMatch,
            ),
          );
      }
    } catch (error) {
      console.error('[SkillZip] Failed to backfill lazy zip hash for skill %s:', skill.id, error);
    }

    return { url, zipHash: hash };
  })().finally(() => {
    inFlightBuilds.delete(flightKey);
  });

  inFlightBuilds.set(flightKey, work);
  return work;
};

/**
 * Ensures the skill's zip exists and returns its accessible download URL and hash.
 */
export const resolveSkillZipUrl = async (
  owner: SkillZipMaterializeOwner,
  skill: MaterializableSkill,
): Promise<{ fullUrl: string; zipHash: string } | undefined> => {
  const resolved = await ensureSkillZip(owner, skill);
  if (!resolved) return undefined;

  const fileService =
    owner.fileService ?? new FileService(owner.db, owner.userId, owner.workspaceId);
  const fullUrl = await fileService.getFullFileUrl(resolved.url);
  if (!fullUrl) return undefined;

  return { fullUrl, zipHash: resolved.zipHash };
};
