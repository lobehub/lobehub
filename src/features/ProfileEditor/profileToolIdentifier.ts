import {
  type AgentPluginEntry,
  getOptedInPluginIds,
  normalizeBuiltinToolIdentifier,
} from '@lobechat/types';

/**
 * The agent's `plugins` and the skill catalog can name the same Market skill
 * differently: `<slug>` on one side and the download-URL identifier
 * `url.<host>.api.v1.skills.<slug>.download` on the other, in either direction
 * (#18708). The profile therefore checks state by canonical identifier
 * ({@link normalizeBuiltinToolIdentifier}) and renders a row under the
 * catalog's own identifier, which every meta / icon / source lookup keys on.
 */

/** Whether `identifier`, in any of its forms, is in a set of canonical ids. */
export const hasProfileToolId = (canonicalIds: ReadonlySet<string>, identifier: string): boolean =>
  canonicalIds.has(normalizeBuiltinToolIdentifier(identifier));

/**
 * Canonical ids of everything on in the profile: what the toolset offers
 * implicitly plus every opted-in entry, minus what is switched off.
 */
export const getProfileEnabledToolIds = (
  implicitToolIds: readonly string[],
  plugins: AgentPluginEntry[] | undefined,
  disabledToolIds: Iterable<string>,
): Set<string> => {
  const ids = new Set(
    [...implicitToolIds, ...getOptedInPluginIds(plugins)].map((id) =>
      normalizeBuiltinToolIdentifier(id),
    ),
  );
  for (const id of disabledToolIds) ids.delete(normalizeBuiltinToolIdentifier(id));
  return ids;
};

/**
 * Maps a config identifier to the identifier the catalog lists it under, or
 * returns it unchanged when the catalog has no such item.
 */
export const createCatalogIdResolver = (
  catalogIdentifiers: Iterable<string>,
): ((identifier: string) => string) => {
  const byCanonical = new Map<string, string>();
  for (const id of catalogIdentifiers) byCanonical.set(normalizeBuiltinToolIdentifier(id), id);
  return (identifier) => byCanonical.get(normalizeBuiltinToolIdentifier(identifier)) ?? identifier;
};
