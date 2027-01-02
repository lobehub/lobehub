// @vitest-environment node
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  userMemories,
  userMemoriesEdges,
  userMemoriesEntities,
  userMemoriesOperations,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { normalizeEntityName, UserMemoryEntityError, UserMemoryEntityModel } from '../entity';

const aliceId = 'entity-test-alice';
const bobId = 'entity-test-bob';
const wsId = 'ws_entity_glossary_test';
const otherWsId = 'ws_entity_glossary_other';

const serverDB: LobeChatDatabase = await getTestDB();

beforeEach(async () => {
  await serverDB.delete(workspaces);
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: aliceId }, { id: bobId }]);
  await serverDB.insert(workspaces).values([
    { id: wsId, name: 'LobeHub', primaryOwnerId: aliceId, slug: 'lobehub-test' },
    { id: otherWsId, name: 'Other WS', primaryOwnerId: bobId, slug: 'other-ws-test' },
  ]);
});

describe('UserMemoryEntityModel', () => {
  it('normalizes names consistently', () => {
    expect(normalizeEntityName('  Open   Sandbox \t')).toBe('open sandbox');
    expect(normalizeEntityName('Post-Training')).toBe('post-training');
  });

  it('creates an entity with parent memory, aliases, glossary metadata, and audit operation', async () => {
    const model = new UserMemoryEntityModel(serverDB, aliceId, wsId);

    const created = await model.create({
      description: 'An isolated cloud sandbox runtime compatible with E2B.',
      glossary: {
        autoMatch: true,
        enabled: true,
        icon: 'box',
        shortDefinition: 'Cloud sandbox runtime compatible with E2B.',
        url: 'https://opensandbox.dev',
      },
      name: 'OpenSandbox',
      names: [
        { kind: 'alias', name: 'Open Sandbox' },
        { kind: 'alias', name: 'OpenSandbox' }, // duplicate of canonical -> skipped
        { kind: 'former', name: 'LobeBox' },
        { kind: 'wrong', name: 'OpenSand' },
      ],
      type: 'product',
      visibility: 'public',
    });

    expect(created.name).toBe('OpenSandbox');
    expect(created.type).toBe('product');
    expect(created.state).toBe('active');
    expect(created.visibility).toBe('public');
    expect(created.workspaceId).toBe(wsId);
    expect(created.userLocked).toBe(true);
    expect(created.glossary).toEqual({
      autoMatch: true,
      enabled: true,
      icon: 'box',
      shortDefinition: 'Cloud sandbox runtime compatible with E2B.',
      url: 'https://opensandbox.dev',
    });
    expect(created.names.map((n) => [n.name, n.kind])).toEqual(
      expect.arrayContaining([
        ['Open Sandbox', 'alias'],
        ['LobeBox', 'former'],
        ['OpenSand', 'wrong'],
      ]),
    );
    expect(created.names).toHaveLength(3);

    const detail = await model.getDetail(created.id);
    expect(detail?.operations.map((o) => o.op)).toContain('create');
  });

  it('supports abstract concept and term types without schema migration', async () => {
    const model = new UserMemoryEntityModel(serverDB, aliceId, wsId);

    const concept = await model.create({
      glossary: { enabled: true, shortDefinition: 'Alignment stage after pre-training.' },
      name: 'post-training',
      type: 'concept',
      visibility: 'public',
    });
    const term = await model.create({
      glossary: { enabled: true, shortDefinition: 'Kubernetes Custom Resource Definition.' },
      name: 'CRD',
      type: 'term',
      visibility: 'public',
    });

    const glossaryList = await model.list({ glossaryOnly: true, types: ['concept', 'term'] });
    expect(glossaryList.total).toBe(2);
    expect(glossaryList.items.map((i) => i.name).sort()).toEqual(['CRD', 'post-training']);
    expect(concept.type).toBe('concept');
    expect(term.type).toBe('term');
  });

  it('enforces personal vs workspace visibility and publicOnly isolation', async () => {
    const alicePersonal = new UserMemoryEntityModel(serverDB, aliceId);
    const aliceWs = new UserMemoryEntityModel(serverDB, aliceId, wsId);
    const bobWs = new UserMemoryEntityModel(serverDB, bobId, wsId);
    const bobOtherWs = new UserMemoryEntityModel(serverDB, bobId, otherWsId);

    await expect(
      alicePersonal.create({ name: 'Invalid Public', visibility: 'public' }),
    ).rejects.toThrow(UserMemoryEntityError);

    const personalSecret = await alicePersonal.create({
      description: 'Private note',
      name: 'Project Apollo',
      type: 'project',
    });
    const wsPrivate = await aliceWs.create({
      name: 'Alice WS Draft',
      type: 'term',
      visibility: 'private',
    });
    const wsPublic = await aliceWs.create({
      glossary: { enabled: true, shortDefinition: 'Shared workspace term' },
      name: 'Kubernetes',
      type: 'product',
      visibility: 'public',
    });
    await bobOtherWs.create({
      name: 'Other Workspace Term',
      type: 'term',
      visibility: 'public',
    });

    // Bob in the same workspace sees only the public workspace entity.
    const bobList = await bobWs.list();
    expect(bobList.items.map((i) => i.id)).toEqual([wsPublic.id]);

    // In publicOnly mode (e.g. shared channel resolution), Alice does NOT leak her personal or private entities.
    const publicOnly = await aliceWs.list({ publicOnly: true });
    expect(publicOnly.items.map((i) => i.id)).toEqual([wsPublic.id]);

    const resolvedPublic = await aliceWs.resolveNames({
      names: ['Project Apollo', 'Alice WS Draft', 'Kubernetes'],
      publicOnly: true,
    });
    expect(resolvedPublic.map((r) => [r.input, r.status])).toEqual([
      ['Project Apollo', 'not_found'],
      ['Alice WS Draft', 'not_found'],
      ['Kubernetes', 'resolved'],
    ]);

    // Bob cannot delete Alice's private workspace entity.
    await expect(bobWs.delete(wsPrivate.id)).rejects.toThrow(UserMemoryEntityError);
    expect(await alicePersonal.findById(personalSecret.id)).not.toBeNull();
  });

  it('preserves old canonical name as a former alias on rename and supports soft delete', async () => {
    const model = new UserMemoryEntityModel(serverDB, aliceId, wsId);

    const entity = await model.create({
      name: 'LobeChat',
      type: 'product',
      visibility: 'public',
    });

    const renamed = await model.update(entity.id, {
      name: 'LobeHub',
      reason: 'Rebranded product',
    });

    expect(renamed.name).toBe('LobeHub');
    expect(renamed.names).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'former', name: 'LobeChat', normalized: 'lobechat' }),
      ]),
    );

    const resolvedOld = await model.resolveNames({ names: ['LobeChat'] });
    expect(resolvedOld[0].status).toBe('resolved');
    expect(resolvedOld[0].entities[0].id).toBe(entity.id);

    const del = await model.delete(entity.id, { reason: 'No longer needed' });
    expect(del.success).toBe(true);
    expect(await model.findById(entity.id)).toBeNull();

    // Parent user_memories row is soft-deleted rather than hard-dropped.
    const [memRow] = await serverDB
      .select()
      .from(userMemories)
      .where(eq(userMemories.id, entity.userMemoryId!));
    expect(memRow.isDeleted).toBe(true);
  });

  it('manages hypothesis lifecycle promotion and alias CRUD', async () => {
    const model = new UserMemoryEntityModel(serverDB, aliceId, wsId);

    const draft = await model.create({
      actor: 'pipeline',
      name: 'calibration',
      state: 'hypothesis',
      type: 'concept',
      visibility: 'public',
    });

    expect(draft.state).toBe('hypothesis');
    expect(draft.userLocked).toBe(false);

    // Hypothesis rows are hidden from default resolveNames unless opted in.
    expect((await model.resolveNames({ names: ['calibration'] }))[0].status).toBe('not_found');
    expect(
      (await model.resolveNames({ includeHypothesis: true, names: ['calibration'] }))[0].status,
    ).toBe('resolved');

    // Promote to active + enable glossary.
    const promoted = await model.setState(draft.id, 'active', {
      enableGlossary: true,
      reason: 'Verified by Neko',
    });
    expect(promoted.state).toBe('active');
    expect(promoted.glossary?.enabled).toBe(true);
    expect(promoted.userLocked).toBe(true);

    const alias = await model.addName(draft.id, '模型校准', 'alias');
    expect(alias.kind).toBe('alias');

    const updatedAlias = await model.updateNameKind(draft.id, alias.id, 'former');
    expect(updatedAlias.kind).toBe('former');

    const removed = await model.removeName(draft.id, alias.id);
    expect(removed.success).toBe(true);
  });

  it('supports auto-live AI-generated entities with aiGeneratedOnly filter and human verify', async () => {
    const model = new UserMemoryEntityModel(serverDB, aliceId, wsId);

    const aiLive = await model.create({
      actor: 'pipeline',
      glossary: { enabled: true, shortDefinition: 'AI extracted definition' },
      name: 'Calibration',
      type: 'concept',
      visibility: 'public',
    });

    // Auto-live: active immediately, marked aiGenerated until a human edits or verifies it.
    expect(aiLive.state).toBe('active');
    expect(aiLive.aiGenerated).toBe(true);
    expect((await model.resolveNames({ names: ['Calibration'] }))[0].status).toBe('resolved');

    const aiList = await model.list({ aiGeneratedOnly: true });
    expect(aiList.items.map((i) => i.id)).toEqual([aiLive.id]);

    const verified = await model.verify(aiLive.id);
    expect(verified.aiGenerated).toBe(false);
    expect(verified.userLocked).toBe(true);
    expect((await model.list({ aiGeneratedOnly: true })).total).toBe(0);
  });

  it('merges entities atomically: migrates aliases, children, edges, marks superseded, and logs op', async () => {
    const model = new UserMemoryEntityModel(serverDB, aliceId, wsId);

    const k8s = await model.create({ name: 'Kubernetes', type: 'product', visibility: 'public' });
    const k8sDup = await model.create({
      description: 'Container orchestration platform',
      glossary: { enabled: true, icon: 'k8s', shortDefinition: 'Container orchestrator' },
      name: 'K8s',
      names: [{ kind: 'alias', name: 'kube' }],
      type: 'product',
      visibility: 'public',
    });
    const crd = await model.create({
      name: 'CRD',
      parentEntityId: k8sDup.id,
      type: 'term',
      visibility: 'public',
    });
    const docker = await model.create({ name: 'Docker', type: 'product', visibility: 'public' });

    // Both entities link to Docker; merging must accumulate evidenceCount without unique conflict.
    await model.linkEntities(k8s.id, docker.id, 'related_to');
    await model.linkEntities(k8sDup.id, docker.id, 'related_to');
    // Edge between k8s and k8sDup must be dropped as a self-loop on merge.
    await model.linkEntities(k8s.id, k8sDup.id, 'related_to');

    const merged = await model.merge({
      keepSourceNameAs: 'alias',
      reason: 'Deduplicate abbreviation',
      sourceEntityId: k8sDup.id,
      targetEntityId: k8s.id,
    });

    expect(merged.id).toBe(k8s.id);
    expect(merged.description).toBe('Container orchestration platform');
    expect(merged.glossary?.icon).toBe('k8s');
    expect(merged.names.map((n) => n.normalized)).toEqual(expect.arrayContaining(['k8s', 'kube']));

    // Source entity is now superseded and hidden from default findById.
    expect(await model.findById(k8sDup.id)).toBeNull();
    const supersededSource = await model.findById(k8sDup.id, true);
    expect(supersededSource?.state).toBe('superseded');

    // Child CRD was reparented onto target Kubernetes.
    const crdAfter = await model.findById(crd.id);
    expect(crdAfter?.parentEntityId).toBe(k8s.id);

    // Edges redirected & accumulated.
    const detail = await model.getDetail(k8s.id);
    const dockerEdge = detail?.edges.find(
      (e) => e.otherEntity?.id === docker.id && e.relation === 'related_to',
    );
    expect(dockerEdge?.evidenceCount).toBe(2);
    expect(detail?.edges.some((e) => e.relation === 'supersedes')).toBe(true);

    // Merge operation logged.
    const ops = await serverDB.select().from(userMemoriesOperations);
    expect(ops.some((o) => o.op === 'merge')).toBe(true);
  });

  it('keeps parent hierarchy acyclic when merging an ancestor into a deeper descendant', async () => {
    const model = new UserMemoryEntityModel(serverDB, aliceId, wsId);

    const rootA = await model.create({ name: 'Platform', type: 'concept', visibility: 'public' });
    const midB = await model.create({
      name: 'Runtime',
      parentEntityId: rootA.id,
      type: 'concept',
      visibility: 'public',
    });
    const leafC = await model.create({
      name: 'Sandbox',
      parentEntityId: midB.id,
      type: 'product',
      visibility: 'public',
    });

    // Merging ancestor rootA into deeper descendant leafC promotes leafC to rootA's parent (null)
    // and reparents midB under leafC, avoiding a midB <-> leafC cycle.
    const merged = await model.merge({
      sourceEntityId: rootA.id,
      targetEntityId: leafC.id,
    });

    expect(merged.id).toBe(leafC.id);
    expect(merged.parentEntityId).toBeNull();

    const midBAfter = await model.findById(midB.id);
    expect(midBAfter?.parentEntityId).toBe(leafC.id);

    // Cycle guard still catches attempts to re-parent leafC back under midB.
    await expect(model.update(leafC.id, { parentEntityId: midB.id })).rejects.toThrow(
      UserMemoryEntityError,
    );
  });

  it('stores symmetric distinct_from edges and prevents parent cycles', async () => {
    const model = new UserMemoryEntityModel(serverDB, aliceId, wsId);

    const a = await model.create({ name: 'Apple Inc', type: 'org', visibility: 'public' });
    const b = await model.create({ name: 'Apple Fruit', type: 'other', visibility: 'public' });

    await model.markDistinct(b.id, a.id, { reason: 'Homonyms' });
    const edges = await serverDB.select().from(userMemoriesEdges);
    expect(edges).toHaveLength(1);
    expect(edges[0].relation).toBe('distinct_from');
    expect(edges[0].sourceMemoryId < edges[0].targetMemoryId).toBe(true);

    // Parent cycle check.
    await model.update(b.id, { parentEntityId: a.id });
    await expect(model.update(a.id, { parentEntityId: b.id })).rejects.toThrow(
      UserMemoryEntityError,
    );
  });

  it('resolves exact, ambiguous, wrong_name, and not_found terms in batch and ranks suggestions', async () => {
    const model = new UserMemoryEntityModel(serverDB, aliceId, wsId);

    const lobehub = await model.create({
      glossary: { enabled: true, shortDefinition: 'AI workspace platform' },
      name: 'LobeHub',
      names: [
        { kind: 'alias', name: 'LH' },
        { kind: 'wrong', name: 'Lobe Hub Space' },
      ],
      type: 'product',
      visibility: 'public',
    });

    // Two distinct entities sharing the same alias "rc" -> ambiguous.
    const spaced = await model.create({
      glossary: { enabled: true, shortDefinition: 'Remote cloud dev box' },
      name: 'Remote  Code',
      names: [{ kind: 'alias', name: 'rc' }],
      type: 'product',
      visibility: 'public',
    });
    await model.create({
      glossary: { enabled: true, shortDefinition: 'Release Candidate build' },
      name: 'Release Candidate',
      names: [{ kind: 'alias', name: 'rc' }],
      type: 'term',
      visibility: 'public',
    });

    const resolved = await model.resolveNames({
      names: ['LH', 'rc', 'Lobe Hub Space', 'UnknownTerm', 'Remote Code', 'Remote   Code'],
    });
    expect(resolved[4]).toMatchObject({ status: 'resolved' });
    expect(resolved[4].entities[0].id).toBe(spaced.id);
    expect(resolved[5]).toMatchObject({ status: 'resolved' });
    expect(resolved[5].entities[0].id).toBe(spaced.id);

    expect(resolved.map((r) => [r.input, r.status])).toEqual([
      ['LH', 'resolved'],
      ['rc', 'ambiguous'],
      ['Lobe Hub Space', 'wrong_name'],
      ['UnknownTerm', 'not_found'],
      ['Remote Code', 'resolved'],
      ['Remote   Code', 'resolved'],
    ]);
    expect(resolved[0].entities[0].id).toBe(lobehub.id);
    expect(resolved[1].entities).toHaveLength(2);
    expect(resolved[2].entities[0].name).toBe('LobeHub');

    const suggestions = await model.suggest({ glossaryOnly: true, query: 'lh' });
    expect(suggestions[0]).toMatchObject({
      entity: expect.objectContaining({ id: lobehub.id, name: 'LobeHub' }),
      matchedBy: 'alias',
      matchedText: 'LH',
    });
  });

  it('prevents orphaned self-reparenting and cleans up invalid entity rows cleanly', async () => {
    const model = new UserMemoryEntityModel(serverDB, aliceId);
    const [orphan] = await serverDB
      .insert(userMemoriesEntities)
      .values({ name: 'Orphan', type: 'term', userId: aliceId, visibility: 'private' })
      .returning();

    const found = await model.findById(orphan.id);
    expect(found?.name).toBe('Orphan');
    expect(found?.state).toBe('active');

    await model.delete(orphan.id);
    expect(await model.findById(orphan.id)).toBeNull();
  });
});
