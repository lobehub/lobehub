import { describe, expect, it } from 'vitest';

import { deleteParams, deletePlaces } from './deletePlaces';
import type { SkillCardData } from './skillCards';

const card = (
  name: string,
  { entry, inLibrary }: { entry?: Partial<SkillCardData['entry']>; inLibrary?: boolean },
) =>
  ({
    entry: entry && { name, ...entry },
    item: inLibrary ? { id: `id-${name}`, name } : undefined,
    key: name,
    name,
  }) as SkillCardData;
const everything = () => true;

describe('deletePlaces', () => {
  it('offers the computer for a skill the library never had', () => {
    const folders = [{ dir: '/me/.agents/skills/a' }, { dir: '/me/.claude/skills/a' }];
    const places = deletePlaces(
      [card('a', { entry: { folders, state: 'local-only' } })],
      everything,
    );

    expect(places).toMatchObject([{ count: 1, key: 'computer' }]);
    expect(deleteParams(places)).toEqual({ dirs: folders.map(({ dir }) => dir), ids: [] });
  });

  it('lets each folder be picked when they only share a name', () => {
    const folders = [{ dir: '/me/.agents/skills/a' }, { dir: '/me/.claude/skills/a' }];
    const places = deletePlaces(
      [card('a', { entry: { folders, state: 'duplicate' }, inLibrary: true })],
      everything,
    );

    expect(places.map((place) => ('folder' in place ? place.folder : place.key))).toEqual([
      'library',
      '~/.agents',
      '~/.claude',
    ]);
    expect(deleteParams(places.slice(2))).toEqual({ dirs: ['/me/.claude/skills/a'], ids: [] });
  });

  it('says where the files stay only when nothing but links goes', () => {
    const linked = { dir: '/me/.claude/skills/a', keptAt: '/me/project/a' };
    const [only] = deletePlaces([card('a', { entry: { folders: [linked] } })], everything);
    expect(only).toMatchObject({ keptAt: '/me/project/a' });

    const both = [linked, { dir: '/me/.agents/skills/a' }];
    const [mixed] = deletePlaces([card('a', { entry: { folders: both } })], everything);
    expect(mixed).toMatchObject({ keptAt: undefined });
  });

  it('counts several skills by place, and leaves out what someone else manages', () => {
    const cards = [
      card('a', { entry: { folders: [{ dir: '/a' }], state: 'synced' }, inLibrary: true }),
      card('b', { entry: { state: 'cloud-only' }, inLibrary: true }),
      card('c', { inLibrary: true }),
    ];
    const places = deletePlaces(cards, ({ id }) => id !== 'id-c');

    expect(places.map(({ count, key }) => [key, count])).toEqual([
      ['library', 2],
      ['computer', 1],
    ]);
    expect(deleteParams(places)).toEqual({ dirs: ['/a'], ids: ['id-a', 'id-b'] });
  });

  it('offers nothing for a folder an older CLI cannot remove', () => {
    expect(deletePlaces([card('a', { entry: { dir: '/a' } })], everything)).toEqual([]);
  });
});
