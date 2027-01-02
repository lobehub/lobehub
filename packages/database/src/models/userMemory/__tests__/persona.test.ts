// @vitest-environment node
import { USER_MEMORY_PERSONA_FILE_TYPE } from '@lobechat/const';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  documentHistories,
  documents,
  userPersonaDocumentHistories,
  userPersonaDocuments,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { UserPersonaModel } from '../persona';

const userId = 'persona-user';

interface MetadataMergeCase {
  expectedMetadata: Record<string, unknown> | null;
  expectedVersion: number;
  initialMetadata?: Record<string, unknown> | null;
  initialPatch?: Record<string, unknown>;
  name: string;
  updateMetadata?: Record<string, unknown> | null;
  updatePatch: Record<string, unknown>;
}

const metadataMergeCases: MetadataMergeCase[] = [
  {
    expectedMetadata: { preference: { concise: true } },
    expectedVersion: 1,
    initialMetadata: { preference: { concise: true } },
    name: 'preserves existing metadata when metadata is undefined and the patch is empty',
    updateMetadata: undefined,
    updatePatch: {},
  },
  {
    expectedMetadata: {
      onboardingUnderstanding: { sessionId: 'session-1' },
      preference: { concise: true },
    },
    expectedVersion: 2,
    initialMetadata: { preference: { concise: true } },
    name: 'preserves existing metadata when metadata is null and applies the patch',
    updateMetadata: null,
    updatePatch: { onboardingUnderstanding: { sessionId: 'session-1' } },
  },
  {
    expectedMetadata: null,
    expectedVersion: 1,
    initialPatch: {},
    name: 'keeps an empty patch over absent metadata as a no-op',
    updatePatch: {},
  },
  {
    expectedMetadata: {
      added: true,
      collision: 'patch',
      replacement: true,
    },
    expectedVersion: 2,
    initialMetadata: { existing: true },
    name: 'uses explicit metadata as the replacement base with patch precedence',
    updateMetadata: { collision: 'metadata', replacement: true },
    updatePatch: { added: true, collision: 'patch' },
  },
];

let personaModel: UserPersonaModel;
const serverDB: LobeChatDatabase = await getTestDB();

beforeEach(async () => {
  await serverDB.delete(documentHistories);
  await serverDB.delete(userPersonaDocumentHistories);
  await serverDB.delete(userPersonaDocuments);
  await serverDB.delete(documents);
  await serverDB.delete(users);

  await serverDB.insert(users).values([{ id: userId }]);

  personaModel = new UserPersonaModel(serverDB, userId);
});

describe('UserPersonaModel', () => {
  it('creates a new persona document with optional diff', async () => {
    const { document, diff } = await personaModel.upsertPersona({
      diffPersona: '- added intro',
      editedBy: 'user',
      memoryIds: ['mem-1'],
      reasoning: 'First draft',
      snapshot: '# Persona',
      sourceIds: ['src-1'],
      persona: '# Persona',
    });

    expect(document.userId).toBe(userId);
    expect(document.version).toBe(1);
    expect(document.persona).toBe('# Persona');
    expect(diff?.previousVersion ?? undefined).toBeUndefined();
    expect(diff?.nextVersion).toBe(1);
    expect(diff?.memoryIds).toEqual(['mem-1']);
    expect(diff?.sourceIds).toEqual(['src-1']);
  });

  it('increments version and records diff on update', async () => {
    await personaModel.upsertPersona({
      persona: '# v1',
    });

    const { document, diff } = await personaModel.upsertPersona({
      diffPersona: '- updated section',
      reasoning: 'Second draft',
      memoryIds: ['mem-2'],
      snapshot: '# v2',
      sourceIds: ['src-2'],
      persona: '# v2',
    });

    expect(document.version).toBe(2);
    expect(diff?.previousVersion).toBe(1);
    expect(diff?.nextVersion).toBe(2);
    expect(diff?.personaId).toBe(document.id);

    const persisted = await serverDB.query.userPersonaDocumentHistories.findMany({
      where: (t, { eq }) => eq(t.userId, userId),
    });
    expect(persisted).toHaveLength(1);
  });

  it('returns the existing document without updating unchanged persona content', async () => {
    const { document: created } = await personaModel.upsertPersona({
      memoryIds: ['mem-1'],
      persona: '# stable persona',
      sourceIds: ['src-1'],
      tagline: 'Stable',
    });
    const existingDiffs = await serverDB.query.userPersonaDocumentHistories.findMany({
      where: (t, { eq }) => eq(t.userId, userId),
    });

    const { diff, document } = await personaModel.upsertPersona({
      memoryIds: ['mem-1'],
      persona: '# stable persona',
      sourceIds: ['src-1'],
      tagline: 'Stable',
    });

    expect(diff).toBeUndefined();
    expect(document.id).toBe(created.id);
    expect(document.version).toBe(1);
    expect(document.updatedAt).toEqual(created.updatedAt);
    expect(document.accessedAt).toEqual(created.accessedAt);

    const persisted = await serverDB.query.userPersonaDocumentHistories.findMany({
      where: (t, { eq }) => eq(t.userId, userId),
    });
    expect(persisted).toHaveLength(existingDiffs.length);
  });

  it('shallowly merges metadata patches into the current persona metadata', async () => {
    await personaModel.upsertPersona({
      metadata: { preference: { concise: true } },
      persona: '# Persona',
    });

    const { diff, document } = await personaModel.upsertPersona({
      diffPersona: '- captured onboarding understanding',
      metadataPatch: {
        onboardingUnderstanding: {
          sessionId: 'session-1',
          sourceFingerprint: 'github@1',
        },
      },
      persona: '# Persona',
    });

    const expectedMetadata = {
      onboardingUnderstanding: {
        sessionId: 'session-1',
        sourceFingerprint: 'github@1',
      },
      preference: { concise: true },
    };
    expect(document.metadata).toEqual(expectedMetadata);
    expect(document.version).toBe(2);
    expect(diff?.metadata).toEqual(expectedMetadata);

    const persisted = await serverDB.query.userPersonaDocuments.findFirst({
      where: (t, { eq }) => eq(t.userId, userId),
    });
    expect(persisted?.metadata).toEqual(expectedMetadata);
  });

  it.each(metadataMergeCases)(
    '$name',
    async ({
      expectedMetadata,
      expectedVersion,
      initialMetadata,
      initialPatch,
      updateMetadata,
      updatePatch,
    }) => {
      await personaModel.upsertPersona({
        metadata: initialMetadata,
        metadataPatch: initialPatch,
        persona: '# Persona',
      });

      const { document } = await personaModel.upsertPersona({
        metadata: updateMetadata,
        metadataPatch: updatePatch,
        persona: '# Persona',
      });

      expect(document.metadata).toEqual(expectedMetadata);
      expect(document.version).toBe(expectedVersion);
    },
  );

  it('does not create a new version when an identical metadata patch is repeated', async () => {
    const params = {
      metadataPatch: {
        onboardingUnderstanding: {
          sessionId: 'session-1',
          sourceFingerprint: 'github@1',
        },
      },
      persona: '# Stable persona',
      snapshot: '# Stable persona',
      tagline: 'Stable',
    };
    const { document: created } = await personaModel.upsertPersona(params);
    const existingDiffs = await serverDB.query.userPersonaDocumentHistories.findMany({
      where: (t, { eq }) => eq(t.userId, userId),
    });

    const { diff, document } = await personaModel.upsertPersona(params);

    expect(document.metadata).toEqual(params.metadataPatch);
    expect(document.version).toBe(created.version);
    expect(diff).toBeUndefined();

    const persisted = await serverDB.query.userPersonaDocumentHistories.findMany({
      where: (t, { eq }) => eq(t.userId, userId),
    });
    expect(persisted).toHaveLength(existingDiffs.length);
  });

  it('skips diff insert when no diff content supplied', async () => {
    const { diff } = await personaModel.upsertPersona({
      persona: '# only persona',
    });

    expect(diff).toBeUndefined();
    const persisted = await serverDB.query.userPersonaDocumentHistories.findMany({
      where: (t, { eq }) => eq(t.userId, userId),
    });
    expect(persisted).toHaveLength(0);
  });

  it('returns latest document for user', async () => {
    await personaModel.upsertPersona({ persona: '# v1' });
    await personaModel.upsertPersona({ persona: '# v2' });

    const latest = await personaModel.getLatestPersonaDocument();
    expect(latest?.persona).toBe('# v2');
    expect(latest?.version).toBe(2);
  });

  describe('appendDiff', () => {
    it('should insert a diff record directly', async () => {
      // First create a persona document to reference
      const { document } = await personaModel.upsertPersona({ persona: '# v1' });

      const diff = await personaModel.appendDiff({
        diffPersona: '- manual change',
        memoryIds: ['mem-manual'],
        nextVersion: 2,
        personaId: document.id,
        previousVersion: 1,
        reasoning: 'Manual diff',
        snapshot: '# v2',
        sourceIds: ['src-manual'],
      });

      expect(diff).toBeDefined();
      expect(diff.personaId).toBe(document.id);
      expect(diff.userId).toBe(userId);
      expect(diff.diffPersona).toBe('- manual change');
      expect(diff.previousVersion).toBe(1);
      expect(diff.nextVersion).toBe(2);
      expect(diff.memoryIds).toEqual(['mem-manual']);
      expect(diff.sourceIds).toEqual(['src-manual']);
    });
  });

  it('lists diffs ordered by createdAt desc', async () => {
    await personaModel.upsertPersona({
      diffPersona: '- change',
      memoryIds: ['mem-1'],
      sourceIds: ['src-1'],
      persona: '# v1',
    });

    await personaModel.upsertPersona({
      diffPersona: '- change 2',
      memoryIds: ['mem-2'],
      sourceIds: ['src-2'],
      persona: '# v2',
    });

    const diffs = await personaModel.listDiffs();
    expect(diffs).toHaveLength(2);
  });

  describe('restoreVersion', () => {
    it('restores a snapshot as a new current version without deleting history', async () => {
      await personaModel.upsertPersona({
        persona: '# v1',
        snapshot: '# v1',
        tagline: 'First',
      });
      await personaModel.upsertPersona({
        persona: '# v2',
        snapshot: '# v2',
        tagline: 'Second',
      });
      const [firstVersion] = (await personaModel.listDiffs()).toReversed();

      const restored = await personaModel.restoreVersion(firstVersion.id);

      expect(restored.document).toMatchObject({
        persona: '# v1',
        tagline: 'First',
        version: 3,
      });
      expect(restored.diff).toMatchObject({
        editedBy: 'user',
        nextVersion: 3,
        previousVersion: 2,
        snapshotPersona: '# v1',
        snapshotTagline: 'First',
      });
      await expect(personaModel.listDiffs()).resolves.toHaveLength(3);
    });

    it('rejects a history entry owned by another user', async () => {
      const otherUserId = 'persona-other-user';
      await serverDB.insert(users).values({ id: otherUserId });
      const otherModel = new UserPersonaModel(serverDB, otherUserId);
      await otherModel.upsertPersona({ persona: '# private', snapshot: '# private' });
      const [otherVersion] = await otherModel.listDiffs();

      await expect(personaModel.restoreVersion(otherVersion.id)).rejects.toThrow(
        'User persona version was not found',
      );
    });

    it('rejects a history entry without a persona snapshot', async () => {
      const { document } = await personaModel.upsertPersona({ persona: '# current' });
      const [history] = await serverDB
        .insert(userPersonaDocumentHistories)
        .values({
          nextVersion: 1,
          personaId: document.id,
          profile: 'default',
          userId,
        })
        .returning();

      await expect(personaModel.restoreVersion(history.id)).rejects.toThrow(
        'User persona version snapshot is unavailable',
      );
    });

    it('clears the current tagline when the restored snapshot has a null tagline', async () => {
      await personaModel.upsertPersona({ persona: '# v1', snapshot: '# v1', tagline: null });
      await personaModel.upsertPersona({
        persona: '# v2',
        snapshot: '# v2',
        tagline: 'Current tagline',
      });
      const [firstVersion] = (await personaModel.listDiffs()).toReversed();

      const restored = await personaModel.restoreVersion(firstVersion.id);

      expect(restored.document).toMatchObject({ persona: '# v1', tagline: null, version: 3 });
    });

    it('restores an empty persona snapshot as a new version', async () => {
      const { document } = await personaModel.upsertPersona({ persona: '# current' });
      const [history] = await serverDB
        .insert(userPersonaDocumentHistories)
        .values({
          nextVersion: 0,
          personaId: document.id,
          profile: 'default',
          snapshotPersona: '',
          userId,
        })
        .returning();

      const restored = await personaModel.restoreVersion(history.id);

      expect(restored.document).toMatchObject({ persona: '', version: 2 });
      expect(restored.diff).toMatchObject({ snapshotPersona: '' });
    });

    it('rejects a history entry from a non-default profile', async () => {
      await personaModel.upsertPersona({
        persona: '# work',
        profile: 'work',
        snapshot: '# work',
      });
      const [workVersion] = await personaModel.listDiffs(50, 'work');

      await expect(personaModel.restoreVersion(workVersion.id)).rejects.toThrow(
        'User persona version was not found',
      );
    });
  });

  describe('document-backed persona links', () => {
    const insertBackingDoc = async (id: string) => {
      const [doc] = await serverDB
        .insert(documents)
        .values({
          content: '# backed',
          fileType: USER_MEMORY_PERSONA_FILE_TYPE,
          id,
          source: 'user-memory:persona:default',
          sourceType: 'agent',
          title: 'Persona',
          totalCharCount: 8,
          totalLineCount: 1,
          userId,
          visibility: 'private',
          workspaceId: null,
        })
        .returning();
      return doc!;
    };

    it('returns an empty list when no backing document is linked, ignoring legacy persona history rows', async () => {
      await personaModel.upsertPersona({ persona: '# legacy v1', snapshot: '# legacy v1' });
      await personaModel.upsertPersona({ persona: '# legacy v2', snapshot: '# legacy v2' });

      expect(await personaModel.listVersions()).toEqual([]);
    });

    it('lists versions from document_histories only', async () => {
      const doc = await insertBackingDoc('doc_persona_hist_1');
      await personaModel.upsertPersona({
        documentId: doc.id,
        persona: '# current',
        recordLegacyHistory: false,
        snapshot: '# current',
        tagline: 'Tag',
      });

      const savedAt1 = new Date('2026-12-20T00:00:00.000Z');
      const savedAt2 = new Date('2026-12-21T00:00:00.000Z');
      const savedAt3 = new Date('2026-12-22T00:00:00.000Z');
      await serverDB.insert(documentHistories).values([
        {
          documentId: doc.id,
          editorData: {
            root: {
              children: [
                {
                  children: [{ text: 'Hello ' }, { code: 'world' }, null],
                  type: 'paragraph',
                },
                { type: 'horizontalrule' },
                'ignored-non-record',
              ],
              type: 'root',
            },
          },
          id: 'dh_1',
          saveSource: 'llm_call',
          savedAt: savedAt1,
          userId,
        },
        {
          documentId: doc.id,
          editorData: { invalid: true },
          id: 'dh_2',
          saveSource: 'manual',
          savedAt: savedAt2,
          userId,
        },
        {
          documentId: doc.id,
          editorData: { root: { type: 'root' } },
          id: 'dh_3',
          saveSource: 'restore',
          savedAt: savedAt3,
          userId,
        },
      ]);

      const allVersions = await personaModel.listVersions(10);
      expect(allVersions).toHaveLength(3);
      expect(allVersions[0]).toMatchObject({
        id: 'dh_3',
        saveSource: 'restore',
        snapshotPersona: '',
        snapshotTagline: 'Tag',
      });
      expect(allVersions[1]).toMatchObject({
        id: 'dh_2',
        saveSource: 'manual',
        snapshotPersona: '',
        snapshotTagline: 'Tag',
      });
      expect(allVersions[2]).toMatchObject({
        id: 'dh_1',
        saveSource: 'llm_call',
        snapshotPersona: 'Hello world',
        snapshotTagline: 'Tag',
      });

      const capped = await personaModel.listVersions(3);
      expect(capped).toHaveLength(3);
    });

    it('deletes the linked backing persona document when deletePersona is called', async () => {
      const doc = await insertBackingDoc('doc_persona_del_1');
      await personaModel.upsertPersona({
        documentId: doc.id,
        persona: '# delete me',
        recordLegacyHistory: false,
      });

      await personaModel.deletePersona();

      expect(await personaModel.getLatestPersonaDocument()).toBeUndefined();
      const remaining = await serverDB
        .select({ id: documents.id })
        .from(documents)
        .where(eq(documents.id, doc.id));
      expect(remaining).toHaveLength(0);
    });

    it('finds a persona by id across updates, isolates owners, and returns undefined after deletion', async () => {
      const { document: created } = await personaModel.upsertPersona({
        persona: 'Initial persona',
        recordLegacyHistory: false,
        tagline: 'v1',
      });

      expect(await personaModel.findById(created.id)).toMatchObject({
        id: created.id,
        persona: 'Initial persona',
      });

      const { document: updated } = await personaModel.upsertPersona({
        persona: 'Updated persona',
        recordLegacyHistory: false,
        tagline: 'v2',
      });
      expect(updated.id).toBe(created.id);
      expect(await personaModel.findById(created.id)).toMatchObject({
        id: created.id,
        persona: 'Updated persona',
        version: updated.version,
      });

      const otherModel = new UserPersonaModel(serverDB, 'other-persona-user');
      expect(await otherModel.findById(created.id)).toBeUndefined();

      await personaModel.deletePersona();
      expect(await personaModel.findById(created.id)).toBeUndefined();
    });
  });
});
