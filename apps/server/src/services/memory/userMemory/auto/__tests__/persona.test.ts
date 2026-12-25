// @vitest-environment node
import { userMemories, userPersonaDocuments, users } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UserPersonaModel } from '@/database/models/userMemory/persona';

const generateObject = vi.hoisted(() => vi.fn());
vi.mock('../runtime', () => ({
  getAutoMemoryRuntime: async () => ({
    billing: { billingMode: 'platform' },
    model: 'deepseek-flash',
    runtime: { generateObject },
  }),
}));

const { AutoPersonaService, parsePersonaUpdate } = await import('../persona');

const db = await getTestDB();
const userId = 'auto-persona-user';
const model = new UserPersonaModel(db, userId);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
const update = (options?: { force?: boolean }) =>
  new AutoPersonaService(db, userId).update(options);

const remember = (count: number, at: Date) =>
  db.insert(userMemories).values(
    Array.from({ length: count }).map((_, i) => ({
      capturedAt: at,
      createdAt: at,
      lastAccessedAt: at,
      memoryLayer: 'preference',
      summary: `summary ${i}`,
      title: `title ${i}`,
      userId,
    })),
  );
const lastTouched = (at: Date) =>
  db
    .update(userPersonaDocuments)
    .set({ updatedAt: at })
    .where(eq(userPersonaDocuments.userId, userId));

beforeEach(async () => {
  generateObject.mockReset();
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
});
afterEach(() => db.delete(users).where(eq(users.id, userId)));

describe('AutoPersonaService', () => {
  it('writes the first persona on the platform bill once there is enough to go on', async () => {
    await remember(4, daysAgo(1));
    expect(await update()).toEqual({ reason: 'not-due', status: 'skipped' });

    await remember(1, daysAgo(1));
    generateObject.mockResolvedValue({
      sections: [{ content: '你做设计。', heading: '身份', target: '' }],
      summary: '第一版',
      tagline: '设计师',
    });
    expect(await update()).toEqual({ status: 'completed', version: 1 });

    const [payload, options] = generateObject.mock.calls[0];
    expect(payload.messages[1].content).toContain('还没有画像');
    expect(options.metadata).toEqual({ billingMode: 'platform', trigger: 'memory' });
    expect(await model.getLatestPersonaDocument()).toMatchObject({
      persona: '## 身份\n\n你做设计。',
      tagline: '设计师',
    });
    // Written just now, so the next night leaves it alone.
    expect(await update()).toEqual({ reason: 'not-due', status: 'skipped' });
    expect(generateObject).toHaveBeenCalledTimes(1);
  });

  it('rewrites a week-old persona section by section and keeps the old version', async () => {
    await model.upsertPersona({ persona: '## A\n\n旧\n\n## B\n\n不变', tagline: '原来的' });
    await remember(1, daysAgo(20));
    await lastTouched(daysAgo(7));
    expect(await update()).toMatchObject({ reason: 'not-due' });

    await remember(1, daysAgo(2));
    generateObject.mockResolvedValue({
      sections: [{ content: '新', heading: 'A', target: 'S1' }],
      summary: 'A 变了',
      tagline: '',
    });
    expect(await update()).toEqual({ status: 'completed', version: 2 });

    const prompt = generateObject.mock.calls[0][0].messages[1].content;
    expect(prompt.match(/\[新 /g)).toHaveLength(1);
    expect(await model.getLatestPersonaDocument()).toMatchObject({
      persona: '## A\n\n新\n\n## B\n\n不变',
      tagline: '原来的',
    });

    const versions = await model.listVersions();
    expect(versions.map((v) => v.snapshotPersona)).toEqual([
      '## A\n\n新\n\n## B\n\n不变',
      '## A\n\n旧\n\n## B\n\n不变',
    ]);
    const { document } = await model.restoreVersion(versions[1].id);
    expect(document).toMatchObject({ persona: '## A\n\n旧\n\n## B\n\n不变', version: 3 });
  });

  it('makes no version when nothing has to change, and waits another week', async () => {
    await model.upsertPersona({ persona: '## A\n\n旧' });
    await lastTouched(daysAgo(7));
    await remember(1, daysAgo(2));
    generateObject.mockResolvedValue({ sections: [], summary: '', tagline: '别的' });

    expect(await update()).toEqual({ status: 'unchanged' });
    expect(await update()).toMatchObject({ reason: 'not-due' });
    expect(await model.getLatestPersonaDocument()).toMatchObject({ tagline: null, version: 1 });
  });

  it('gives way to a change the user made while the model was writing', async () => {
    await model.upsertPersona({ persona: '## A\n\n旧' });
    await remember(1, daysAgo(2));
    generateObject.mockImplementation(async () => {
      await model.upsertPersona({ editedBy: 'user', persona: '## A\n\n用户恢复的' });
      return {
        sections: [{ content: '模型写的', heading: 'A', target: 'S1' }],
        summary: '',
        tagline: '',
      };
    });

    expect(await update({ force: true })).toEqual({ reason: 'changed', status: 'skipped' });
    expect((await model.getLatestPersonaDocument())?.persona).toBe('## A\n\n用户恢复的');
  });

  it('stays due after a failed call', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    await remember(5, daysAgo(1));
    generateObject.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({
      sections: [{ content: 'x', heading: 'A', target: '' }],
      summary: '',
      tagline: '',
    });

    expect(await update()).toEqual({ error: 'timeout', status: 'failed' });
    expect(await update()).toMatchObject({ status: 'completed' });
    quiet.mockRestore();
  });

  it('treats an answer without sections as a failed call', () => {
    for (const answer of [undefined, null, {}, { sections: 'none' }])
      expect(() => parsePersonaUpdate(answer)).toThrow('no sections list');
    expect(parsePersonaUpdate({ sections: [null] }).sections).toEqual([
      { content: '', heading: '', target: '' },
    ]);
  });
});
