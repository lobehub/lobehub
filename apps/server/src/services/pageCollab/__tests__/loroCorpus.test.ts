// @vitest-environment node
/**
 * Stored documents moved to Loro must reach the room, and come back out of it, as
 * the Yjs path keeps them (the stored-document corpus of lobe-editor Task 2;
 * fixtures copied from lobe-editor src/__tests__/stored-document-corpus/fixtures).
 *
 * Guards the lobe-editor fix (feat/loro-collab 95cba6a): seeding and pulling load the
 * stored document without running Lexical transforms, so readers write nothing back.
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

const storedIds = (node: any, ids = new Set<string>()): Set<string> => {
  if (!node || typeof node !== 'object') return ids;
  if (Array.isArray(node)) {
    for (const child of node) storedIds(child, ids);
    return ids;
  }
  if (typeof node.id === 'string') ids.add(node.id);
  if (typeof node.$?.properties?.nodeId === 'string') ids.add(node.$.properties.nodeId);
  storedIds(node.children, ids);
  return ids;
};

/**
 * Node keys differ between editors, and so do the ids each one mints for a node the
 * stored document left without one; types, text and stored ids must not. The root's
 * direction is left out: the Yjs path re-derives it (null), the Loro path keeps the stored
 * value (asserted on its own below).
 */
const shapeOf = (stored: Set<string>) => {
  const id = (value: unknown) =>
    typeof value === 'string' && !stored.has(value) ? '<minted>' : value;
  const shape = (node: any, top = false): unknown => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((child) => shape(child));
    const { direction, key: _key, ...rest } = node;
    const out: Record<string, unknown> = Object.fromEntries(
      Object.entries(rest).map(([k, v]) => [k, shape(v)]),
    );
    if (!top) out.direction = direction;
    if ('id' in node) out.id = id(node.id);
    if (node.$?.properties?.nodeId)
      out.$ = {
        ...node.$,
        properties: { ...node.$.properties, nodeId: id(node.$.properties.nodeId) },
      };
    return out;
  };
  return (root: unknown) => shape(root, true);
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
    it(`${id}: the Loro seed and reader keep the stored structure`, async () => {
      const input = load(id);
      const yjs = await viaYjs(input);
      const loro = (await projectLoroPageState(await loroSeed(input))).editorData as any;

      const shape = shapeOf(storedIds(input.root));
      expect(count(loro.root, 'paragraph')).toBe(count(yjs.root, 'paragraph'));
      expect(shape(loro.root)).toEqual(shape(yjs.root));
      expect(loro.root.direction).toBe(input.root.direction);
    });

    it(`${id}: a reader of the seeded room shows it as stored and writes nothing`, async () => {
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
    });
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
