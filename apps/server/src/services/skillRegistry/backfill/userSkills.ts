import { buildUserSkillIdentifier } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import {
  documents,
  globalFiles,
  SKILL_BUNDLE_FILE_TYPE,
  SKILL_INDEX_FILENAME,
  USER_SKILL_SOURCE,
} from '@lobechat/database/schemas';
import type { SkillResourceMeta } from '@lobechat/types';
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import { unzipSync } from 'fflate';
import { sha256 } from 'js-sha256';
import pMap from 'p-map';

import {
  AgentSkillRegistryModel,
  type ImportedVersionInput,
} from '@/database/models/agentSkillRegistry';
import { FileModel } from '@/database/models/file';
import {
  type UserSkillFile,
  UserSkillModel,
  type UserSkillVersion,
} from '@/database/models/userSkill';

import { validateSkillName } from '../../skillManagement/frontmatter';
import { packSkillArchive } from '../../userSkill/archive';
import { skillStorage } from '../../userSkill/storage';
import { skillRegistryStorage } from '../storage';
import {
  type BackfillOptions,
  type BackfillStats,
  countSkip,
  emptyStats,
  errorMessage,
  isMigratedFrom,
  isUniqueViolation,
  splitSkillMd,
  toSingleLine,
} from './shared';

const STORE = 'user-skills';

interface Owner {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/** Bundle files read from storage a few at a time. */
const STORAGE_READ_CONCURRENCY = 5;

/**
 * A bundle's current files (`skills/file`, and `skills/script` from before
 * it) by path: text from the document, a binary file's bytes from its `files`
 * row.
 */
const readBundleFiles = async (
  owner: Owner,
  bundleFiles: UserSkillFile[],
): Promise<Map<string, Buffer>> => {
  const binaryIds = bundleFiles.flatMap((file) => (file.fileId ? [file.fileId] : []));
  const stored = binaryIds.length
    ? await new FileModel(owner.db, owner.userId, owner.workspaceId).findByIds(binaryIds)
    : [];
  const entries = await pMap(
    bundleFiles,
    async (file): Promise<[string, Buffer]> => {
      if (!file.fileId) return [file.path, Buffer.from(file.content)];
      const row = stored.find((item) => item.id === file.fileId);
      if (!row) throw new Error(`Skill file ${file.path} names a file that is not there`);
      return [file.path, Buffer.from(await skillStorage.read(owner, row.url))];
    },
    { concurrency: STORAGE_READ_CONCURRENCY },
  );
  return new Map(entries);
};

/**
 * A version's package: its `SKILL.md`, the files beside it, and its zip in
 * storage.
 *
 * A version from before archives recorded its `SKILL.md` alone. For the
 * latest one, `bundleFiles` (the bundle's current files, what the library
 * serves for it today) are packaged with it, so the migrated skill keeps its
 * scripts and references. An older one stays `SKILL.md` only: which files it
 * had then was never recorded.
 */
const loadPackage = async (
  owner: Owner,
  version: Pick<UserSkillVersion, 'archive' | 'content'>,
  bundleFiles?: UserSkillFile[],
): Promise<{ files: Map<string, Buffer>; skillMd: string; zipHash: string }> => {
  if (!version.archive) {
    const skillMd = version.content ?? '';
    const files = bundleFiles?.length ? await readBundleFiles(owner, bundleFiles) : new Map();
    const { bytes, hash } = packSkillArchive(
      skillMd,
      [...files].map(([path, data]) => ({ data, path })),
    );
    await skillRegistryStorage.storeZip(owner, hash, bytes);
    return { files, skillMd, zipHash: hash };
  }

  const bytes = await skillStorage.read(owner, version.archive.url);
  const files = new Map<string, Buffer>();
  let skillMd = '';
  for (const [path, data] of Object.entries(unzipSync(bytes))) {
    if (path.endsWith('/')) continue;
    if (path === SKILL_INDEX_FILENAME) skillMd = new TextDecoder().decode(data);
    else files.set(path, Buffer.from(data));
  }

  // The archive is already a `global_files` row by its hash (the version's
  // `files` row registered it): the registry version points at it as is.
  const zipHash = sha256(bytes);
  const [registered] = await owner.db
    .select({ hashId: globalFiles.hashId })
    .from(globalFiles)
    .where(eq(globalFiles.hashId, zipHash))
    .limit(1);
  if (!registered) await skillRegistryStorage.storeZip(owner, zipHash, bytes);
  return { files, skillMd, zipHash };
};

/**
 * Moves the user skill library — `skills/bundle` documents with source
 * `user-skills`, bound to no agent — into the registry as private library
 * skills. The identifier stays `user-skills:<name>`, so tasks and runs that
 * name a skill keep resolving it.
 *
 * Every version comes along under its own number, its note, its date and the
 * origin the library recorded (`sourceOrigin`). A version's zip is the one it
 * was published as, referenced by hash; its files are stored once more by
 * content hash, as the registry serves them.
 *
 * The legacy documents are left as they are. A name the library already holds
 * in the same scope is logged as a conflict and skipped. The versions record
 * the bundle they came from, which a rerun checks to skip it.
 */
export const backfillUserSkills = async (
  db: LobeChatDatabase,
  { batchSize, execute, limit, log = () => {} }: BackfillOptions,
): Promise<BackfillStats> => {
  const stats = emptyStats();
  let cursor = '';

  const skip = (reason: string, fields: Record<string, unknown>) => {
    countSkip(stats, reason);
    log({ event: 'skip', reason, store: STORE, ...fields });
  };

  for (;;) {
    const bundles = await db
      .select({
        createdAt: documents.createdAt,
        description: documents.description,
        filename: documents.filename,
        id: documents.id,
        title: documents.title,
        updatedAt: documents.updatedAt,
        userId: documents.userId,
        workspaceId: documents.workspaceId,
      })
      .from(documents)
      .where(
        and(
          gt(documents.id, cursor),
          eq(documents.fileType, SKILL_BUNDLE_FILE_TYPE),
          eq(documents.source, USER_SKILL_SOURCE),
          isNull(documents.parentId),
          sql`${documents.isDeleted} IS NOT TRUE`,
        ),
      )
      .orderBy(asc(documents.id))
      .limit(batchSize);
    if (!bundles.length) break;
    cursor = bundles.at(-1)!.id;

    for (const bundle of bundles) {
      if (limit !== undefined && stats.migrated >= limit) return stats;
      stats.scanned++;
      const fields = {
        documentId: bundle.id,
        name: bundle.filename,
        userId: bundle.userId,
        workspaceId: bundle.workspaceId,
      };

      let name: string;
      try {
        name = validateSkillName(bundle.filename ?? '');
      } catch {
        skip('invalidName', fields);
        continue;
      }

      const owner: Owner = {
        db,
        userId: bundle.userId,
        workspaceId: bundle.workspaceId ?? undefined,
      };
      const registry = new AgentSkillRegistryModel(db, owner.userId, owner.workspaceId);
      const legacy = new UserSkillModel(db, owner.userId, owner.workspaceId);

      try {
        const existing = await registry.findLibraryByName(name);
        if (existing) {
          if (await isMigratedFrom(db, existing.id, bundle.id)) stats.alreadyMigrated++;
          else skip('nameTaken', { ...fields, skillId: existing.id });
          continue;
        }

        const listed = await legacy.listVersions(bundle.id);
        const latestListed = listed.at(-1);
        // The bundle as the library serves it now: needed when the latest
        // version has no archive of its own to carry its files.
        const current =
          latestListed?.archive === undefined ? await legacy.findById(bundle.id) : undefined;
        // A skill always has a version; one without falls back to its current content.
        const versions: Pick<
          UserSkillVersion,
          'archive' | 'content' | 'createdAt' | 'note' | 'origin' | 'version'
        >[] = listed.length
          ? listed
          : [{ content: current?.content ?? '', createdAt: bundle.createdAt, version: 1 }];
        // Numbers are kept unless the legacy metadata lost them.
        const renumber = versions.some((v) => !Number.isInteger(v.version) || v.version < 1);

        if (!execute) {
          stats.migrated++;
          log({ event: 'plan', store: STORE, versions: versions.length, ...fields });
          continue;
        }

        const imported: ImportedVersionInput[] = [];
        for (const [i, version] of versions.entries()) {
          const isLatest = i === versions.length - 1;
          const { files, skillMd, zipHash } = await loadPackage(
            owner,
            version,
            isLatest ? current?.files : undefined,
          );
          const { body, data } = splitSkillMd(skillMd);
          const description =
            toSingleLine(data.description) ||
            toSingleLine(bundle.description) ||
            toSingleLine(bundle.title) ||
            name;
          const resources: Record<string, SkillResourceMeta> = files.size
            ? await skillRegistryStorage.storeFiles(owner, zipHash, files)
            : {};
          imported.push({
            content: body,
            createdAt: version.createdAt,
            description,
            manifest: { ...data, description, name },
            note: version.note,
            origin: {
              kind: 'migration',
              sourceDocumentId: bundle.id,
              ...(version.origin && { sourceOrigin: version.origin }),
            },
            resources,
            version: renumber ? i + 1 : version.version,
            zipFileHash: zipHash,
          });
        }

        const skill = await registry.importLibrarySkill({
          createdAt: bundle.createdAt,
          identifier: buildUserSkillIdentifier(name),
          name,
          updatedAt: bundle.updatedAt,
          versions: imported,
          visibility: 'private',
        });
        stats.migrated++;
        log({
          event: 'migrate',
          skillId: skill.id,
          store: STORE,
          versions: imported.length,
          ...fields,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          // Another write took the name between the check and the insert.
          skip('nameTaken', fields);
        } else {
          stats.failed++;
          log({ error: errorMessage(error), event: 'fail', store: STORE, ...fields });
        }
      }
    }

    log({ cursor, event: 'batch', execute, store: STORE, ...stats });
  }

  return stats;
};
