// Node-only entry point shared by the CLI and personal Market procedures.
import { BlockList, isIP } from 'node:net';

import { z } from 'zod';

import { McpCategory } from './mcp';

export const PLUGIN_CATEGORIES: Exclude<`${McpCategory}`, 'all' | 'discover'>[] = Object.values(
  McpCategory,
).filter((category) => category !== McpCategory.All && category !== McpCategory.Discover);
export const IDENTIFIER_REGEX = /^[\da-z][\d_a-z-]*$/;

/** Dedicated, personal-only Market OAuth provider isolated from Skill/workspace GitHub tokens. */
export const GITHUB_PUBLISHER_PROVIDER_ID = 'github-publisher' as const;

/**
 * Minimum GitHub OAuth scopes needed to verify ownership of public repositories
 * (identity, organization membership/admin checks for org repos and moves, and email).
 */
export const GITHUB_PUBLISH_SCOPES = ['read:org', 'read:user', 'user:email'] as const;

/** Additional GitHub OAuth scope needed only when publishing or claiming from a private repo. */
export const GITHUB_PRIVATE_REPO_SCOPE = 'repo' as const;

export const getGithubPublishScopes = (includePrivateRepos = false): string[] =>
  includePrivateRepos
    ? [...GITHUB_PUBLISH_SCOPES, GITHUB_PRIVATE_REPO_SCOPE]
    : [...GITHUB_PUBLISH_SCOPES];

// BlockList also checks IPv4-mapped IPv6 literals against the IPv4 ranges.
const privateNetworks = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const)
  privateNetworks.addSubnet(address, prefix);
privateNetworks.addAddress('::', 'ipv6');
privateNetworks.addAddress('::1', 'ipv6');
privateNetworks.addSubnet('fc00::', 7, 'ipv6');
privateNetworks.addSubnet('fe80::', 10, 'ipv6');

export const isLocalOrPrivateHttpUrl = (value: string): boolean => {
  const parsed = URL.parse(value);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase().replaceAll(/^\[|\]$|\.+$/g, '');
  const family = isIP(host);
  if (family) return privateNetworks.check(host, family === 6 ? 'ipv6' : 'ipv4');
  return !host || /(?:^|\.)(?:localhost|local|internal)$/.test(host);
};

export const hasUrlCredentials = (value: string): boolean => {
  const url = URL.parse(value);
  if (!url) return false;
  if (url.username || url.password) return true;
  const keys = [...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()];
  return keys.some((key) =>
    /(?:key|token|secret|password|passwd|signature|authorization|credential|auth|^sig|^code)$/i.test(
      key.replaceAll(/[-_.]/g, ''),
    ),
  );
};

const httpUrlSchema = z
  .string()
  .trim()
  .pipe(z.url({ protocol: /^https?$/ }))
  .refine((value) => !hasUrlCredentials(value), 'Remove credentials from public URLs.');

export const publicMcpEndpointSchema = httpUrlSchema.refine(
  (value) => !isLocalOrPrivateHttpUrl(value),
  'The endpoint points to a local or private network address. Use a public endpoint.',
);

const pluginLocalizationInputSchema = z.object({
  description: z.string().optional(),
  locale: z.string().trim().min(2),
  name: z.string().trim().min(1).optional(),
  summary: z.string().optional(),
  tags: z.array(z.string().trim().min(1)).optional(),
});

const firstLocalizationSchema = pluginLocalizationInputSchema.extend({
  description: z.string(),
  name: z.string().trim().min(1),
});

const uniqueLocales = (localizations: { locale: string }[], context: z.RefinementCtx) => {
  const seen = new Set<string>();
  for (const [index, localization] of localizations.entries()) {
    if (seen.has(localization.locale)) {
      context.addIssue({
        code: 'custom',
        message: `Duplicate localization locale "${localization.locale}"`,
        path: [index, 'locale'],
      });
    }
    seen.add(localization.locale);
  }
};

const pluginPublishDataSchema = z.object({
  author: z.string().optional(),
  authorUrl: httpUrlSchema.optional(),
  category: z.enum(PLUGIN_CATEGORIES).optional(),
  cloudEndpoint: publicMcpEndpointSchema.optional(),
  description: z.string().optional(),
  homepage: httpUrlSchema.optional(),
  icon: z.string().optional(),
  localizations: z.array(pluginLocalizationInputSchema).superRefine(uniqueLocales).optional(),
  name: z.string().trim().min(1),
  prompts: z.array(z.record(z.string(), z.unknown())).optional(),
  resources: z.array(z.record(z.string(), z.unknown())).optional(),
  tags: z.array(z.string()).optional(),
  tools: z.array(z.record(z.string(), z.unknown())).optional(),
  version: z.string().trim().min(1),
});

export const publishPluginInputSchema = pluginPublishDataSchema.extend({
  description: z.string().trim().min(1),
  gitUrl: httpUrlSchema.refine(
    (value) => /^https?:\/\/(?:www\.)?github\.com\/[\w.-]+\/[\w.-]+\/?$/i.test(value),
    'Expected a GitHub repository URL',
  ),
  identifier: z
    .string()
    .trim()
    .regex(
      IDENTIFIER_REGEX,
      'Identifier must start with an alphanumeric character and contain only lowercase letters, numbers, hyphens, or underscores',
    ),
  localizations: z.array(firstLocalizationSchema).superRefine(uniqueLocales).optional(),
});

export const publishPluginVersionInputSchema = z.object({
  data: pluginPublishDataSchema,
  identifier: z.string().trim().min(1),
});
