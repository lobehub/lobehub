// Node-only entry point shared by the CLI and personal Market procedures.
import { BlockList, isIP } from 'node:net';

import { z } from 'zod';

import { McpCategory } from './mcp';

export const PLUGIN_CATEGORIES: Exclude<`${McpCategory}`, 'all' | 'discover'>[] = Object.values(
  McpCategory,
).filter((category) => category !== McpCategory.All && category !== McpCategory.Discover);
export const IDENTIFIER_REGEX = /^[\da-z][\d_a-z-]*$/;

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

const publicWsEndpointSchema = z
  .string()
  .trim()
  .pipe(z.url({ protocol: /^wss?$/ }))
  .refine((value) => !hasUrlCredentials(value), 'Remove credentials from public URLs.')
  .refine(
    (value) => !isLocalOrPrivateHttpUrl(value),
    'The endpoint points to a local or private network address. Use a public endpoint.',
  );

const MAX_CONFIG_SCHEMA_BYTES = 32_768;
const MAX_CONFIG_SCHEMA_DEPTH = 20;
const MAX_DEPLOYMENT_OPTIONS = 10;

const NON_SECRET_KEY_REGEX =
  /^(?:continuationtoken|cursortoken|nextpagetoken|nexttoken|pagetoken|prevtoken|resumetoken|synctoken|publickey|pubkey|primarykey|foreignkey|cachekey|sortkey|partitionkey|idempotencykey|maxtokens|mintokens|totaltokens)$/;

const SECRET_KEY_SUFFIX_REGEX =
  /(?:secret|password|passwd|privatekey|apikey|signingkey|encryptionkey|masterkey|accesskey|authkey|sessionkey|servicekey|mastertoken|authorization|bearer|credentials?|cookie|token|pat)$/;

const KNOWN_SECRET_LITERAL_REGEX =
  /^(?:sk-[\da-z_-]{16,}|gh[oprsu]_[\da-z]{20,}|github_pat_[\da-z_]{20,}|xox[abprs]-[\da-z-]{10,}|akia[\da-z]{16}|aiza[\da-z_-]{20,}|glpat-[\da-z_-]{16,})$/i;

const SAFE_TEMPLATE_REGEX =
  /^(?:(?:bearer|token|basic|apikey)\s+)?(?:\{\{\s*[a-z_][\w.-]*\s*}}|\$\{\s*[a-z_][\w.-]*\s*}|\$[A-Z_][\dA-Z_]*|<[a-z_][\w\s-]*>|your_[A-Z_]*(?:key|token|secret|password|passwd|credential)[A-Z_]*|replace[-_]?me|change[-_]?me|placeholder|xxx+|\*{3,})$/i;

export const isSecretKeyName = (name: string): boolean => {
  const normalized = name.toLowerCase().replaceAll(/[._-]/g, '');
  if (!normalized || NON_SECRET_KEY_REGEX.test(normalized)) return false;
  return SECRET_KEY_SUFFIX_REGEX.test(normalized);
};

export const isSafeTemplateValue = (value: unknown): boolean => {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  const unwrapped = trimmed.replace(/^(?:bearer|token|basic|apikey)\s+/i, '');
  if (KNOWN_SECRET_LITERAL_REGEX.test(unwrapped)) return false;
  return SAFE_TEMPLATE_REGEX.test(trimmed);
};

const containsSecretInConfigSchema = (
  node: unknown,
  inSecretProperty: boolean,
  depth: number,
): 'depth' | 'secret' | null => {
  if (depth > MAX_CONFIG_SCHEMA_DEPTH) return 'depth';
  if (!node || typeof node !== 'object') return null;

  if (Array.isArray(node)) {
    for (const item of node) {
      const found = containsSecretInConfigSchema(item, false, depth + 1);
      if (found) return found;
    }
    return null;
  }

  const record = node as Record<string, unknown>;
  if (inSecretProperty) {
    if (!isSafeTemplateValue(record.default) || !isSafeTemplateValue(record.const)) {
      return 'secret';
    }
    if (Array.isArray(record.examples) && record.examples.some((ex) => !isSafeTemplateValue(ex))) {
      return 'secret';
    }
  } else {
    for (const field of ['default', 'const'] as const) {
      const val = record[field];
      if (typeof val === 'string' && KNOWN_SECRET_LITERAL_REGEX.test(val.trim())) {
        return 'secret';
      }
    }
  }

  for (const [key, value] of Object.entries(record)) {
    if (
      (key === 'properties' || key === 'patternProperties') &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      for (const [propName, propSchema] of Object.entries(value as Record<string, unknown>)) {
        const found = containsSecretInConfigSchema(
          propSchema,
          isSecretKeyName(propName),
          depth + 1,
        );
        if (found) return found;
      }
      continue;
    }
    const found = containsSecretInConfigSchema(value, false, depth + 1);
    if (found) return found;
  }

  return null;
};

export const publicOAuthConfigSchema = z.strictObject({
  authorizationServerMetadataUrl: publicMcpEndpointSchema.optional(),
  clientId: z.string().trim().min(1).max(255).optional(),
  dynamicClientRegistration: z.boolean().optional(),
  pkce: z.literal('S256').optional(),
  protectedResourceMetadataUrl: publicMcpEndpointSchema.optional(),
  scopes: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  type: z.enum(['none', 'public']),
});

const configSchemaInput = z
  .record(z.string(), z.unknown())
  .superRefine((schema, ctx) => {
    if (JSON.stringify(schema).length > MAX_CONFIG_SCHEMA_BYTES) {
      ctx.addIssue({
        code: 'custom',
        message: `configSchema must be at most ${MAX_CONFIG_SCHEMA_BYTES} bytes`,
      });
      return;
    }
    const violation = containsSecretInConfigSchema(schema, false, 0);
    if (violation === 'depth') {
      ctx.addIssue({
        code: 'custom',
        message: `configSchema exceeds maximum nesting depth of ${MAX_CONFIG_SCHEMA_DEPTH}`,
      });
    } else if (violation === 'secret') {
      ctx.addIssue({
        code: 'custom',
        message: 'Remove secret default, const, or example values from configSchema.',
      });
    }
  })
  .nullable()
  .optional();

const findSecretInDetails = (
  node: unknown,
  depth: number,
  path: string[],
): { key: string; path: string[]; reason: 'depth' | 'literal' } | null => {
  if (depth > MAX_CONFIG_SCHEMA_DEPTH) return { key: path.at(-1) ?? '', path, reason: 'depth' };
  if (!node || typeof node !== 'object') return null;

  if (Array.isArray(node)) {
    for (const [index, item] of node.entries()) {
      const itemPath = [...path, String(index)];
      if (typeof item === 'string') {
        const trimmed = item.trim();
        const unwrapped = trimmed.replace(/^(?:bearer|token|basic|apikey)\s+/i, '');
        if (KNOWN_SECRET_LITERAL_REGEX.test(unwrapped) || hasUrlCredentials(trimmed)) {
          return { key: String(index), path: itemPath, reason: 'literal' };
        }
      } else {
        const found = findSecretInDetails(item, depth + 1, itemPath);
        if (found) return found;
      }
    }
    return null;
  }

  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    const nextPath = [...path, key];
    if (typeof value === 'string') {
      const trimmed = value.trim();
      const unwrapped = trimmed.replace(/^(?:bearer|token|basic|apikey)\s+/i, '');
      if (KNOWN_SECRET_LITERAL_REGEX.test(unwrapped) || hasUrlCredentials(trimmed)) {
        return { key, path: nextPath, reason: 'literal' };
      }
      if (isSecretKeyName(key) && !isSafeTemplateValue(value)) {
        return { key, path: nextPath, reason: 'literal' };
      }
      continue;
    }
    if (value !== null && typeof value === 'object') {
      const found = findSecretInDetails(value, depth + 1, nextPath);
      if (found) return found;
      continue;
    }
    if (isSecretKeyName(key) && !isSafeTemplateValue(value)) {
      return { key, path: nextPath, reason: 'literal' };
    }
  }

  return null;
};

const findSecretArgIndex = (args?: string[]): number => {
  if (!args) return -1;
  for (const [index, arg] of args.entries()) {
    const eqIndex = arg.indexOf('=');
    if (eqIndex > 0) {
      const rawKey = arg.slice(0, eqIndex).replace(/^-+/, '');
      const rawVal = arg.slice(eqIndex + 1);
      if (isSecretKeyName(rawKey) && !isSafeTemplateValue(rawVal)) {
        return index;
      }
    }
    const unwrapped = arg.trim().replace(/^(?:bearer|token|basic|apikey)\s+/i, '');
    if (KNOWN_SECRET_LITERAL_REGEX.test(unwrapped) || hasUrlCredentials(arg.trim())) {
      return index;
    }
  }
  return -1;
};

const installationDetailsInput = z
  .record(z.string(), z.unknown())
  .superRefine((details, ctx) => {
    if (JSON.stringify(details).length > MAX_CONFIG_SCHEMA_BYTES) {
      ctx.addIssue({
        code: 'custom',
        message: `installationDetails must be at most ${MAX_CONFIG_SCHEMA_BYTES} bytes`,
      });
      return;
    }
    if (details.oauth !== undefined && details.oauth !== null) {
      const parsed = publicOAuthConfigSchema.safeParse(details.oauth);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          ctx.addIssue({
            code: 'custom',
            message: issue.message,
            path: ['oauth', ...issue.path],
          });
        }
      }
    }
    const secret = findSecretInDetails(details, 0, []);
    if (secret?.reason === 'depth') {
      ctx.addIssue({
        code: 'custom',
        message: `installationDetails exceeds maximum nesting depth of ${MAX_CONFIG_SCHEMA_DEPTH}`,
        path: secret.path,
      });
    } else if (secret) {
      ctx.addIssue({
        code: 'custom',
        message: `Replace literal secret value at "${secret.key}" with a placeholder template (for example {{${secret.key.toUpperCase()}}}).`,
        path: secret.path,
      });
    }
  })
  .nullable()
  .optional();

const deploymentConnectionSchema = z
  .strictObject({
    args: z.array(z.string().max(1000)).max(50).optional(),
    command: z.string().trim().min(1).max(255).optional(),
    configSchema: configSchemaInput,
    type: z.enum(['http', 'sse', 'stdio', 'websocket']),
    url: z.string().trim().max(2048).optional(),
  })
  .superRefine((conn, ctx) => {
    if (conn.type === 'stdio') {
      if (!conn.command) {
        ctx.addIssue({
          code: 'custom',
          message: 'stdio deployment connections require a non-empty "command".',
          path: ['command'],
        });
      }
      if (conn.url !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'stdio deployment connections must not include "url".',
          path: ['url'],
        });
      }
      const badArgIndex = findSecretArgIndex(conn.args);
      if (badArgIndex !== -1) {
        ctx.addIssue({
          code: 'custom',
          message:
            'Replace literal secret values in stdio args with a placeholder template (for example {{config.API_KEY}}).',
          path: ['args', badArgIndex],
        });
      }
      return;
    }

    if (conn.command !== undefined || conn.args !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: `${conn.type} deployment connections must not include "command" or "args".`,
      });
    }
    if (!conn.url) {
      ctx.addIssue({
        code: 'custom',
        message: `${conn.type} deployment connections require a "url".`,
        path: ['url'],
      });
      return;
    }
    const urlCheck =
      conn.type === 'websocket'
        ? publicWsEndpointSchema.safeParse(conn.url)
        : publicMcpEndpointSchema.safeParse(conn.url);
    if (!urlCheck.success) {
      ctx.addIssue({
        code: 'custom',
        message: urlCheck.error.issues[0].message,
        path: ['url'],
      });
    }
  });

export const pluginDeploymentOptionInputSchema = z.strictObject({
  connection: deploymentConnectionSchema,
  description: z.string().max(2000).nullable().optional(),
  installationDetails: installationDetailsInput,
  installationMethod: z.string().trim().min(1).max(50),
  isRecommended: z.boolean().optional(),
  oauth: publicOAuthConfigSchema.nullable().optional(),
});

const nonEmptyArtifactField = z.string().trim().min(1).max(255).optional();

export const pluginArtifactsInputSchema = z
  .strictObject({
    docker: z
      .strictObject({ imageName: nonEmptyArtifactField, tag: nonEmptyArtifactField })
      .optional(),
    npm: z
      .strictObject({ packageName: nonEmptyArtifactField, version: nonEmptyArtifactField })
      .optional(),
    pypi: z
      .strictObject({ packageName: nonEmptyArtifactField, version: nonEmptyArtifactField })
      .optional(),
  })
  .nullable()
  .optional();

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
  artifacts: pluginArtifactsInputSchema,
  author: z.string().optional(),
  authorUrl: httpUrlSchema.optional(),
  category: z.enum(PLUGIN_CATEGORIES).optional(),
  cloudEndpoint: publicMcpEndpointSchema.nullable().optional(),
  deploymentOptions: z
    .array(pluginDeploymentOptionInputSchema)
    .max(MAX_DEPLOYMENT_OPTIONS, `At most ${MAX_DEPLOYMENT_OPTIONS} deployment options are allowed`)
    .nullable()
    .optional(),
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

export const pluginOverrideKeySchema = z.enum(['artifacts', 'cloudEndpoint', 'deploymentOptions']);
export type PluginOverrideKey = z.infer<typeof pluginOverrideKeySchema>;

export const getRequestedPluginOverrides = (manifest: {
  artifacts?: unknown;
  cloudEndpoint?: unknown;
  deploymentOptions?: unknown;
}): PluginOverrideKey[] => {
  const keys: PluginOverrideKey[] = [];
  if (manifest.artifacts !== undefined) keys.push('artifacts');
  if (manifest.cloudEndpoint === null) keys.push('cloudEndpoint');
  if (manifest.deploymentOptions !== undefined) keys.push('deploymentOptions');
  return keys;
};

export const publishPluginVersionInputSchema = z.object({
  data: pluginPublishDataSchema,
  identifier: z.string().trim().min(1),
});
