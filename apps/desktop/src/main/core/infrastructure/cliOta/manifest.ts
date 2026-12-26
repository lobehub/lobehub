import semver from 'semver';
import * as z from 'zod/v4';

import { rendererTreeSchema } from '../coreOta/manifest';

/**
 * What this desktop build offers a CLI bundle: the env and files it passes to the CLI
 * (`LOBEHUB_CLI_EMBEDDED`, the app sign-in file, the ota root). Bump it, and `HOST_API` in
 * scripts/buildCliOta.mjs, when the desktop provides something new to the CLI. Each desktop polls
 * the feed of its own host API, so an older one keeps the last CLI that runs on it. When to raise
 * which number: the `desktop-cli-compat` skill.
 */
export const CLI_HOST_API = 1;

/** The bundle entry inside a version dir; `package.json` beside `dist/` carries the version. */
export const CLI_ENTRY = 'dist/index.js';

export const cliManifestSchema = z
  .object({
    channel: z.enum(['stable', 'beta', 'canary', 'nightly']),
    minHostApi: z.number().int().nonnegative(),
    minNode: z.string().refine((value) => semver.valid(value) !== null),
    objectsBaseUrl: z.url(),
    rollout: z.number().min(0).max(1).default(1),
    schemaVersion: z.literal(1),
    signature: z.string().min(1),
    tree: rendererTreeSchema.refine(
      (tree) => tree.some((file) => file.path === CLI_ENTRY),
      `missing ${CLI_ENTRY}`,
    ),
    version: z.string().refine((value) => semver.valid(value) !== null && value.length <= 64),
  })
  .strict();

export type CliManifest = z.infer<typeof cliManifestSchema>;

export type CliCompatibility = { hostApi: number; node: string };

export const incompatibilityOf = (
  manifest: Pick<CliManifest, 'minHostApi' | 'minNode'>,
  host: CliCompatibility,
): string | null => {
  if (manifest.minHostApi > host.hostApi) return 'host-api';
  if (!semver.gte(semver.coerce(host.node) ?? '0.0.0', manifest.minNode)) return 'node';
  return null;
};
