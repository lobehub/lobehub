// @vitest-environment node
import { createHeadlessEditor } from '@lobehub/editor/headless';
import { LoroDoc } from 'loro-crdt';
import { describe, expect, it } from 'vitest';

import { openLoroPageFork, projectLoroPageState } from '../loroFork';
import { emptyEditorData } from '../seed';

const editorDataOf = (markdown: string) => {
  const editor = createHeadlessEditor();
  editor.hydrateMarkdown(markdown, { keepId: true });
  const { editorData } = editor.export();
  editor.destroy();
  return editorData;
};

const seedState = async (markdown: string, title?: string) => {
  const seed = await openLoroPageFork(undefined, editorDataOf(markdown));
  if (title) seed.setTitle(title);
  const state = seed.encodeState();
  seed.destroy();
  return state;
};

describe('openLoroPageFork', () => {
  it('seeds a Loro room from the stored body and title', async () => {
    const state = await seedState('# Title\n\npara one\n', 'Plan');

    expect(LoroDoc.fromSnapshot(state).getTree('lexical').roots()).toHaveLength(1);
    const projected = await projectLoroPageState(state);
    expect(projected.markdown).toBe('# Title\n\npara one\n');
    expect(projected.title).toBe('Plan');
    expect(projected.lostBlocks).toBe(false);
  });

  it('sends only its own edits, which merge with a concurrent writer', async () => {
    const room = LoroDoc.fromSnapshot(await seedState('para one\n\npara two\n'));
    const state = room.export({ mode: 'snapshot' });

    const agent = await openLoroPageFork(state, undefined, { commitMessage: 'agent:u1' });
    const user = await openLoroPageFork(state);
    expect(agent.hasChanges()).toBe(false);

    agent.editor.hydrateMarkdown('para one agent\n\npara two\n');
    user.editor.hydrateMarkdown('para one\n\npara two user\n');
    expect(agent.hasChanges()).toBe(true);

    const agentUpdate = agent.diff();
    room.import(agentUpdate);
    room.import(user.diff());
    agent.destroy();
    user.destroy();

    expect((await projectLoroPageState(room.export({ mode: 'snapshot' }))).markdown).toBe(
      'para one agent\n\npara two user\n',
    );
    // The agent's commits carry its marker, which clients read as an agent write.
    const scratch = LoroDoc.fromSnapshot(state);
    const before = scratch.oplogVersion();
    scratch.import(agentUpdate);
    const { changes } = scratch.exportJsonUpdates(before, scratch.oplogVersion());
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.every((change) => change.msg === 'agent:u1')).toBe(true);
  });

  it('addresses each node by the same LiteXML id in every fork of the room', async () => {
    const state = await seedState('para one\n\npara two\n');
    const a = await openLoroPageFork(state);
    const b = await openLoroPageFork(state);

    const stableOf = (fork: typeof a) => {
      const xml = fork.editor.export({ litexml: true }).litexml ?? '';
      const ids = fork.stableIds();
      return [...xml.matchAll(/id="([^"]+)"/g)].map(([, id]) => ids.get(id) ?? id);
    };
    const fromA = stableOf(a);
    a.destroy();
    const fromB = stableOf(b);
    b.destroy();

    expect(fromA.length).toBeGreaterThan(0);
    expect(fromA.every((id) => /^[\w-]+$/.test(id))).toBe(true);
    expect(fromB).toEqual(fromA);
  });

  it('reports the room version it read', async () => {
    const state = await seedState('para one\n');
    const fork = await openLoroPageFork(state);
    const read = fork.baseVersion;
    fork.destroy();

    expect(read).toEqual(LoroDoc.fromSnapshot(state).oplogVersion().encode());
    expect((await projectLoroPageState(state)).version).toEqual(read);
  });
});

describe('projectLoroPageState', () => {
  it('tells an emptied body from one that never arrived', async () => {
    const seeded = await seedState('para one\n');
    expect((await projectLoroPageState(seeded)).erasedBody()).toBe(false);

    const fork = await openLoroPageFork(seeded);
    fork.editor.hydrateEditorData(emptyEditorData(), { keepId: true });
    const room = LoroDoc.fromSnapshot(seeded);
    room.import(fork.diff());
    fork.destroy();

    const emptied = await projectLoroPageState(room.export({ mode: 'snapshot' }));
    expect(emptied.markdown.trim()).toBe('');
    expect(emptied.erasedBody()).toBe(true);
  });

  it('counts a rename as no erased body', async () => {
    const seeded = await seedState('para one\n', 'First');
    const fork = await openLoroPageFork(seeded);
    fork.setTitle('Second');
    const room = LoroDoc.fromSnapshot(seeded);
    room.import(fork.diff());
    fork.destroy();

    const projected = await projectLoroPageState(room.export({ mode: 'snapshot' }));
    expect(projected.title).toBe('Second');
    expect(projected.erasedBody()).toBe(false);
  });
});
