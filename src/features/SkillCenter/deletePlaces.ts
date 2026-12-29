import { skillRootLabel } from '../SkillSync/skillSyncView';
import type { SkillCardData } from './skillCards';

/** One place skills can be deleted from. */
export type DeletePlace =
  | { count: number; ids: string[]; key: 'library' }
  | {
      count: number;
      dirs: string[];
      /** Set for one of several folders that share the skill's name. */
      folder?: string;
      key: string;
      /** Set when only links go: where the files stay. */
      keptAt?: string;
    };

type SkillFolders = NonNullable<NonNullable<SkillCardData['entry']>['folders']>;

const keptAt = (folders: SkillFolders) =>
  folders.every((folder) => folder.keptAt) ? folders[0].keptAt : undefined;

/**
 * Where these skills are. Different skills that share one name are a choice each, because
 * deleting one of them is a way to settle which is meant.
 */
export const deletePlaces = (
  cards: SkillCardData[],
  canDelete: (item: NonNullable<SkillCardData['item']>) => boolean,
): DeletePlace[] => {
  const ids = cards.flatMap(({ item }) => (item && canDelete(item) ? item.id : []));
  const library: DeletePlace[] = ids.length > 0 ? [{ count: ids.length, ids, key: 'library' }] : [];

  const here = cards.flatMap(({ entry }) => (entry?.folders?.length ? [entry.folders] : []));
  if (here.length === 0) return library;
  if (cards.length === 1 && cards[0].entry?.state === 'duplicate')
    return [
      ...library,
      ...here[0].map((folder) => ({
        count: 1,
        dirs: [folder.dir],
        folder: skillRootLabel(folder.dir),
        keptAt: folder.keptAt,
        key: folder.dir,
      })),
    ];
  return [
    ...library,
    {
      count: here.length,
      dirs: here.flat().map(({ dir }) => dir),
      keptAt: here.length === 1 ? keptAt(here[0]) : undefined,
      key: 'computer',
    },
  ];
};

/** What is left of the places once some are unticked. */
export const deleteParams = (places: DeletePlace[]): { dirs: string[]; ids: string[] } => ({
  dirs: places.flatMap((place) => ('dirs' in place ? place.dirs : [])),
  ids: places.flatMap((place) => ('ids' in place ? place.ids : [])),
});
