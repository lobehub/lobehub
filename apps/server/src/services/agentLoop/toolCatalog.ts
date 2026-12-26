import { builtinTools } from '@lobechat/builtin-tools';

import { sha256 } from './host/seal';

export interface ToolCatalog {
  hash: string;
  json: string;
}

let cached: ToolCatalog | undefined;
let serialized: Map<string, string>;

/**
 * Every built-in manifest this process was built with, by identifier.
 * A turn names it by hash, and the engine asks for the body only when it does
 * not hold that hash yet, so a release needs no ordering between the two.
 */
export const toolCatalog = (): ToolCatalog => {
  if (cached) return cached;
  serialized = new Map(
    builtinTools
      .map((tool) => [tool.identifier, JSON.stringify(tool.manifest)] as const)
      .sort(([left], [right]) => (left < right ? -1 : 1)),
  );
  const json = `{${[...serialized].map(([id, manifest]) => `${JSON.stringify(id)}:${manifest}`).join(',')}}`;
  cached = { hash: sha256(json), json };
  return cached;
};

/** What a turn carries for one tool: nothing when the catalog holds exactly this manifest. */
export const inlineManifest = (manifest: { identifier: string }) => {
  toolCatalog();
  const json = JSON.stringify(manifest);
  return serialized.get(manifest.identifier) === json ? '' : json;
};
