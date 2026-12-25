// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { userPersonaDocumentHistories, userPersonaDocuments, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { UserPersonaModel } from '../persona';

const userId = 'persona-guards-user';
const otherUserId = 'persona-guards-other-user';
const missingUserId = 'persona-guards-missing-user';

const serverDB: LobeChatDatabase = await getTestDB();

const cleanup = () =>
  serverDB.delete(users).where(inArray(users.id, [userId, otherUserId, missingUserId]));

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(cleanup);

describe('UserPersonaModel guards', () => {
  it('refuses to write a persona for a user that does not exist', async () => {
    const model = new UserPersonaModel(serverDB, missingUserId);

    await expect(model.upsertPersona({ persona: 'ghost' })).rejects.toThrow(
      'User persona owner was not found',
    );
    expect(
      await serverDB
        .select()
        .from(userPersonaDocuments)
        .where(inArray(userPersonaDocuments.userId, [missingUserId])),
    ).toEqual([]);
  });

  it('records a diff when only source ids are provided', async () => {
    const model = new UserPersonaModel(serverDB, userId);

    const { diff, document } = await model.upsertPersona({
      persona: 'sourced persona',
      sourceIds: ['source-1'],
    });

    expect(document.sourceIds).toEqual(['source-1']);
    expect(diff).toMatchObject({
      editedBy: 'agent',
      nextVersion: 1,
      personaId: document.id,
      snapshot: 'sourced persona',
      sourceIds: ['source-1'],
    });
  });

  it('reads the default profile through the getLatestDocument alias', async () => {
    const model = new UserPersonaModel(serverDB, userId);
    await model.upsertPersona({ persona: 'default persona' });
    await model.upsertPersona({ persona: 'work persona', profile: 'work' });

    expect((await model.getLatestDocument())?.persona).toBe('default persona');
    expect((await model.getLatestDocument('work'))?.persona).toBe('work persona');
    expect(await new UserPersonaModel(serverDB, otherUserId).getLatestDocument()).toBeUndefined();
  });

  it('lists default-profile versions of the user with the default limit', async () => {
    const model = new UserPersonaModel(serverDB, userId);
    await model.upsertPersona({ persona: 'v1', snapshot: 'v1' });
    await model.upsertPersona({ persona: 'v2', snapshot: 'v2' });
    await model.upsertPersona({ persona: 'work', profile: 'work', snapshot: 'work' });
    await new UserPersonaModel(serverDB, otherUserId).upsertPersona({
      persona: 'theirs',
      snapshot: 'theirs',
    });

    const versions = await model.listVersions();

    expect(versions.map(({ snapshotPersona }) => snapshotPersona).sort()).toEqual(['v1', 'v2']);
  });

  describe('deletePersona', () => {
    it('is a no-op when the profile has no persona', async () => {
      const model = new UserPersonaModel(serverDB, userId);
      await model.upsertPersona({ persona: 'work persona', profile: 'work' });

      await expect(model.deletePersona()).resolves.toBeUndefined();

      expect((await model.getLatestDocument('work'))?.persona).toBe('work persona');
    });

    it('deletes the default profile of the user only', async () => {
      const model = new UserPersonaModel(serverDB, userId);
      const otherModel = new UserPersonaModel(serverDB, otherUserId);
      await model.upsertPersona({ persona: 'mine' });
      await model.upsertPersona({ persona: 'work persona', profile: 'work' });
      await otherModel.upsertPersona({ persona: 'theirs' });

      await model.deletePersona();

      expect(await model.getLatestDocument()).toBeUndefined();
      expect((await model.getLatestDocument('work'))?.persona).toBe('work persona');
      expect((await otherModel.getLatestDocument())?.persona).toBe('theirs');
    });
  });
});

describe('UserPersonaModel.replaceVersion', () => {
  const model = new UserPersonaModel(serverDB, userId);
  const write = async (persona: string) => (await model.upsertPersona({ persona })).document;

  it.each([
    ['no history entry', () => serverDB.delete(userPersonaDocumentHistories)],
    [
      'an entry without a snapshot',
      () =>
        serverDB
          .update(userPersonaDocumentHistories)
          .set({ snapshotPersona: null, snapshotTagline: null }),
    ],
  ])('keeps a version restorable that had %s', async (_, damage) => {
    const { document } = await model.upsertPersona({
      persona: 'old',
      snapshot: 'old',
      tagline: 'old tagline',
    });
    await damage().where(eq(userPersonaDocumentHistories.userId, userId));

    expect(await model.replaceVersion(document, { persona: 'new' })).toMatchObject({
      persona: 'new',
      version: 2,
    });

    const versions = await model.listVersions();
    expect(versions.map((v) => [v.nextVersion, v.snapshotPersona, v.snapshotTagline])).toEqual([
      [2, 'new', 'old tagline'],
      [1, 'old', 'old tagline'],
    ]);
    expect((await model.restoreVersion(versions[1].id)).document.persona).toBe('old');
  });

  it('writes nothing over a persona that changed, appeared or was deleted since', async () => {
    const base = await write('first');
    await write('second');
    expect(await model.replaceVersion(base, { persona: 'late' })).toBeUndefined();
    expect(await model.replaceVersion(undefined, { persona: 'late' })).toBeUndefined();
    expect((await model.getLatestPersonaDocument())?.persona).toBe('second');

    const latest = await model.getLatestPersonaDocument();
    await model.deletePersona();
    expect(await model.replaceVersion(latest, { persona: 'late' })).toBeUndefined();
    expect(await model.getLatestPersonaDocument()).toBeUndefined();
  });

  it('confirms a version without making a new one', async () => {
    const base = await write('text');
    const old = new Date('2026-01-01');
    await serverDB
      .update(userPersonaDocuments)
      .set({ updatedAt: old })
      .where(eq(userPersonaDocuments.userId, userId));

    await model.confirmVersion({ id: base.id, version: 99 });
    expect((await model.getLatestPersonaDocument())?.updatedAt).toEqual(old);
    await model.confirmVersion(base);
    const confirmed = await model.getLatestPersonaDocument();
    expect(confirmed?.version).toBe(1);
    expect(confirmed!.updatedAt.getTime()).toBeGreaterThan(old.getTime());
  });
});
