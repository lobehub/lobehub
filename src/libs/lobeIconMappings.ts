import { LobeBase, providerMappings, Spark } from '@lobehub/icons';

/**
 * Brands @lobehub/icons ships artwork for but does not map to a provider id yet
 * (checked against 6.21.0). `ProviderIcon` and `ProviderCombine` look ids up in
 * this shared table, so appending here covers every surface. Each entry names
 * the id it must resolve and is skipped once the package maps that id itself;
 * drop the entry after the installed release does.
 */
const LOCAL_PROVIDER_MAPPINGS = [
  { Icon: LobeBase, keywords: ['lobebase'], probe: 'lobebase' },
  { Icon: Spark, keywords: ['sparkmaas'], probe: 'sparkmaas' },
];

let registered = false;

export const registerLocalIconMappings = () => {
  if (registered) return;
  registered = true;

  for (const { probe, ...mapping } of LOCAL_PROVIDER_MAPPINGS) {
    const mapped = providerMappings.some((item) =>
      item.keywords.some((keyword) => keyword.toLowerCase() === probe),
    );
    if (!mapped) providerMappings.push(mapping);
  }
};
