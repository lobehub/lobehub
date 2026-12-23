// @vitest-environment node
/**
 * Stored documents moved to Loro must reach the room, and come back out of it, as
 * the Yjs path keeps them (the stored-document corpus of lobe-editor Task 2;
 * fixtures copied from lobe-editor src/__tests__/stored-document-corpus/fixtures).
 *
 * KNOWN RED until lobe-editor's Loro plugin keeps the stored-load path (Task 8a
 * follow-up, see task-8c-report.md "For 8a"): marked `it.fails`. When the fix
 * lands these start passing, `it.fails` reports them, and they become `it`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { LoroDoc } from 'loro-crdt';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { openPageFork, projectPageState } from '../fork';
import { openLoroPageFork, projectLoroPageState } from '../loroFork';

const FIXTURES = ['shape-tablecell-inline-children', 'markdown-md-01', 'markdown-md-40'];

const load = (id: string) =>
  JSON.parse(readFileSync(path.join(__dirname, 'fixtures/storedCorpus', `${id}.json`), 'utf8'))
    .input;

// Node keys differ between editors; types, text and stored ids must not.
const shape = (node: any): unknown => {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(shape);
  const { key: _key, ...rest } = node;
  return Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, shape(v)]));
};

const count = (node: any, type: string): number =>
  !node || typeof node !== 'object'
    ? 0
    : (node.type === type ? 1 : 0) +
      (Array.isArray(node.children)
        ? node.children.reduce((sum: number, child: any) => sum + count(child, type), 0)
        : 0);

const viaYjs = async (input: unknown) => {
  const seed = await openPageFork(undefined, input as any);
  const state = Y.encodeStateAsUpdate(seed.doc);
  seed.destroy();
  return (await projectPageState(state)).editorData as any;
};

const loroSeed = async (input: unknown) => {
  const seed = await openLoroPageFork(undefined, input as any);
  const state = seed.encodeState();
  seed.destroy();
  return state;
};

describe('stored documents through the Loro room', () => {
  for (const id of FIXTURES) {
    it.fails(
      `${id}: the Loro seed and reader keep the stored structure (KNOWN RED: 8a)`,
      async () => {
        const input = load(id);
        const yjs = await viaYjs(input);
        const loro = (await projectLoroPageState(await loroSeed(input))).editorData as any;

        expect(count(loro.root, 'paragraph')).toBe(count(yjs.root, 'paragraph'));
        expect(shape(loro.root)).toEqual(shape(yjs.root));
      },
    );

    it.fails(
      `${id}: a reader of the seeded room shows it as stored and writes nothing (KNOWN RED: 8a)`,
      async () => {
        const input = load(id);
        const yjs = await viaYjs(input);
        const reader = await openLoroPageFork(await loroSeed(input));
        const paragraphs = count((reader.editor.export().editorData as any).root, 'paragraph');
        const changed = reader.hasChanges();
        reader.destroy();

        expect({ changed, paragraphs }).toEqual({
          changed: false,
          paragraphs: count(yjs.root, 'paragraph'),
        });
      },
    );
  }

  it('the Yjs path keeps the stored structure (baseline)', async () => {
    const input = load('shape-tablecell-inline-children');
    expect(count((await viaYjs(input)).root, 'paragraph')).toBe(count(input.root, 'paragraph'));
  });

  it('a plain page stays as stored through the Loro room', async () => {
    const input = (await viaYjs(load('shape-tablecell-inline-children'))) && {
      root: {
        children: [
          {
            children: [
              {
                detail: 0,
                format: 0,
                mode: 'normal',
                style: '',
                text: 'para',
                type: 'text',
                version: 1,
              },
            ],
            direction: null,
            format: '',
            indent: 0,
            textFormat: 0,
            textStyle: '',
            type: 'paragraph',
            version: 1,
          },
        ],
        direction: null,
        format: '',
        indent: 0,
        type: 'root',
        version: 1,
      },
    };
    const state = await loroSeed(input);
    const reader = await openLoroPageFork(state);
    expect(reader.hasChanges()).toBe(false);
    reader.destroy();
    expect(LoroDoc.fromSnapshot(state).getTree('lexical').roots()).toHaveLength(1);
  });
});
