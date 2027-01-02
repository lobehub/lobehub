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
  /^(?:continuationtoken|cursortoken|nextpagetoken|nexttoken|pagetoken|prevtoken|resumetoken|synctoken|publickey|pubkey|primarykey|foreignkey|cachekey|sortkey|partitionkey|idempotencykey|routingkey|shardkey|uniquekey|hotkey|shortcutkey|objectkey|rowkey|rangekey|hashkey|mapkey|groupkey|joinkey|localekey|translationkey|i18nkey|labelkey|iconkey|themekey|tabkey|nodekey|itemkey|fieldkey|columnkey|recordkey|projectkey|issuekey|boardkey|spacekey|sitekey|querykey|statekey|eventkey|messagekey|metrickey|featurekey|flagkey|contextkey|maxtokens|mintokens|totaltokens|oauth)$/;

const NON_SECRET_AUTH_FLAG_REGEX =
  /^(?:enable|use|require|requires|need|needs|allow|disable|skip|no|has|is|supports|with|without|force|check|verify)auth$/;

const SECRET_KEY_SUFFIX_REGEX =
  /(?:secret|password|passwd|pwd|passphrase|key|authorization|bearer|credentials?|cookie|token|pat)$/;

const SECRET_AUTH_HEADER_REGEX =
  /(?:^|x|api|proxy|client|user|app|basic|digest|bearer|service|server|webhook|gateway|custom)auth$/;

const KNOWN_SECRET_LITERAL_REGEX =
  /^(?:sk-[\da-z_-]{16,}|sk_(?:live|test)_\w{12,}|rk_(?:live|test)_\w{12,}|gh[oprsu]_[\da-z]{20,}|github_pat_\w{20,}|xox[abprs]-[\da-z-]{10,}|akia[\da-z]{16}|aiza[\da-z_-]{20,}|glpat-[\da-z_-]{16,}|sb_secret_[\da-z_-]{12,}|sbp_[\da-z]{20,}|npm_[\da-z]{20,}|pypi-[\da-z_-]{20,}|hf_[\da-z]{20,}|eyj[\da-z_-]{10,}\.eyj[\da-z_-]{10,}\.[\da-z_-]{10,})$/i;

const SAFE_TEMPLATE_REGEX =
  /^(?:(?:bearer|token|basic|apikey)\s+)?(?:\{\{\s*[a-z_][\w.-]*\s*}}|\$\{\s*[a-z_][\w.-]*\s*}|\$[a-z_]\w*|<[a-z_][\w\s.-]*>|your[_-][a-z_-]*(?:key|token|secret|password|passwd|credential|auth)[a-z_-]*|replace[_-]?me|change[_-]?me|placeholder|x{3,}|\*{3,})$/i;

const unwrapAuthScheme = (value: string): string =>
  value.trim().replace(/^(?:bearer|token|basic|apikey)\s+/i, '');

export const isSecretKeyName = (name: string): boolean => {
  const normalized = name.toLowerCase().replaceAll(/[._-]/g, '');
  if (
    !normalized ||
    NON_SECRET_KEY_REGEX.test(normalized) ||
    NON_SECRET_AUTH_FLAG_REGEX.test(normalized)
  ) {
    return false;
  }
  return SECRET_KEY_SUFFIX_REGEX.test(normalized) || SECRET_AUTH_HEADER_REGEX.test(normalized);
};

export const isSafeTemplateValue = (value: unknown): boolean => {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (KNOWN_SECRET_LITERAL_REGEX.test(unwrapAuthScheme(trimmed))) return false;
  return SAFE_TEMPLATE_REGEX.test(trimmed);
};

const isKnownSecretLiteral = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (KNOWN_SECRET_LITERAL_REGEX.test(unwrapAuthScheme(trimmed))) return true;
  if (/^bearer\s+\S+/i.test(trimmed) && !isSafeTemplateValue(trimmed)) return true;
  return false;
};

const containsSecretInConfigSchema = (
  node: unknown,
  inSecretProperty: boolean,
  depth: number,
  literal = false,
): 'depth' | 'secret' | null => {
  if (depth > MAX_CONFIG_SCHEMA_DEPTH) return 'depth';
  if (node === null || typeof node !== 'object') {
    if (!literal) return null;
    if (inSecretProperty && !isSafeTemplateValue(node)) return 'secret';
    return typeof node === 'string' &&
      (isKnownSecretLiteral(node) || hasUrlCredentials(node.trim()))
      ? 'secret'
      : null;
  }

  if (Array.isArray(node)) {
    for (const item of node) {
      const found = containsSecretInConfigSchema(item, inSecretProperty, depth + 1, literal);
      if (found) return found;
    }
    return null;
  }

  for (const [key, value] of Object.entries(node)) {
    if (
      !literal &&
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
    // Subschemas constrain the same value. Inside a literal, keys are data, not schema keywords.
    const found = containsSecretInConfigSchema(
      value,
      inSecretProperty || (literal && isSecretKeyName(key)),
      depth + 1,
      literal || ['default', 'const', 'examples', 'enum'].includes(key),
    );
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
    const violation = containsSecretInConfigSchema(schema, false, 0);
    if (violation === 'depth') {
      ctx.addIssue({
        code: 'custom',
        message: `configSchema exceeds maximum nesting depth of ${MAX_CONFIG_SCHEMA_DEPTH}`,
      });
    } else if (violation === 'secret') {
      ctx.addIssue({
        code: 'custom',
        message: 'Remove secret default, const, examples, or enum values from configSchema.',
      });
    } else if (Buffer.byteLength(JSON.stringify(schema)) > MAX_CONFIG_SCHEMA_BYTES) {
      ctx.addIssue({
        code: 'custom',
        message: `configSchema must be at most ${MAX_CONFIG_SCHEMA_BYTES} bytes`,
      });
    }
  })
  .nullable()
  .optional();

const isSecretEnvPair = (raw: string): boolean => {
  const eqIndex = raw.indexOf('=');
  if (eqIndex <= 0) return false;
  const key = raw.slice(0, eqIndex).trim();
  const val = raw.slice(eqIndex + 1);
  if (isKnownSecretLiteral(val) || hasUrlCredentials(val.trim())) return true;
  return isSecretKeyName(key) && !isSafeTemplateValue(val);
};

const isSecretHeaderPair = (raw: string): boolean => {
  const colonIndex = raw.indexOf(':');
  if (colonIndex <= 0) return false;
  const key = raw.slice(0, colonIndex).trim();
  const val = raw.slice(colonIndex + 1).trim();
  if (isKnownSecretLiteral(val) || hasUrlCredentials(val)) return true;
  return isSecretKeyName(key) && !isSafeTemplateValue(val);
};

const isSecretUserPass = (raw: string): boolean => {
  const colonIndex = raw.indexOf(':');
  if (colonIndex <= 0) return false;
  const pass = raw.slice(colonIndex + 1);
  return pass.length > 0 && !isSafeTemplateValue(pass);
};

const findSecretArgIndex = (args?: string[]): number => {
  if (!args) return -1;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const trimmed = arg.trim();
    const eqIndex = arg.indexOf('=');
    if (eqIndex > 0) {
      const rawKey = arg.slice(0, eqIndex).replace(/^-+/, '');
      const rawVal = arg.slice(eqIndex + 1);
      const lowerKey = rawKey.toLowerCase();
      if (lowerKey === 'header' || rawKey === 'H') {
        if (isSecretHeaderPair(rawVal)) return index;
      } else if (lowerKey === 'env' || rawKey === 'e') {
        if (isSecretEnvPair(rawVal)) return index;
      } else if (lowerKey === 'user' || rawKey === 'u') {
        if (isSecretUserPass(rawVal)) return index;
      } else if (
        (isSecretKeyName(rawKey) && !isSafeTemplateValue(rawVal)) ||
        isKnownSecretLiteral(rawVal) ||
        hasUrlCredentials(rawVal.trim())
      ) {
        return index;
      }
    } else if (arg.startsWith('-') && index + 1 < args.length) {
      const next = args[index + 1];
      const flag = arg.replace(/^-+/, '');
      if (arg === '-H' || arg === '--header') {
        if (isSecretHeaderPair(next)) return index + 1;
      } else if (arg === '-e' || arg === '--env') {
        if (isSecretEnvPair(next)) return index + 1;
      } else if (arg === '-u' || arg === '--user') {
        if (isSecretUserPass(next)) return index + 1;
      } else if (
        flag.length > 0 &&
        isSecretKeyName(flag) &&
        (isKnownSecretLiteral(next) ||
          (!/^--[a-z]/i.test(next.trim()) && !isSafeTemplateValue(next)))
      ) {
        return index + 1;
      }
    }

    if (isKnownSecretLiteral(trimmed) || hasUrlCredentials(trimmed)) {
      return index;
    }
  }
  return -1;
};

const hasSecretInCommandString = (command: string): boolean => {
  const matches = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g);
  if (!matches) return false;
  const tokens = matches.map((token) =>
    token.replace(/^(['"])(.*)\1$/, '$2').replace(/^([^=]+)=(['"])(.*)\2$/, '$1=$3'),
  );
  return findSecretArgIndex(tokens) !== -1;
};

const isUnsafeEnvOrHeaderValue = (
  name: string,
  value: unknown,
  isSecretFlag?: boolean,
): boolean => {
  if (typeof value !== 'string') return true;
  if (isKnownSecretLiteral(value) || hasUrlCredentials(value.trim())) return true;
  if ((isSecretFlag === true || isSecretKeyName(name)) && !isSafeTemplateValue(value)) return true;
  return false;
};

const nameValueEntrySchema = z
  .strictObject({
    description: z.string().max(500).optional(),
    isSecret: z.boolean().optional(),
    name: z.string().trim().min(1).max(200),
    required: z.boolean().optional(),
    value: z.string().max(1000).optional(),
  })
  .superRefine((entry, ctx) => {
    if (
      entry.value !== undefined &&
      isUnsafeEnvOrHeaderValue(entry.name, entry.value, entry.isSecret)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: `Replace literal secret value for "${entry.name}" with a placeholder template (for example {{${entry.name.toUpperCase()}}}).`,
        path: ['value'],
      });
    }
    if (entry.description !== undefined && hasSecretInCommandString(entry.description)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Remove literal secret values from description (use a placeholder template).',
        path: ['description'],
      });
    }
  });

const envOrHeadersRecordSchema = z
  .record(z.string().max(200), z.string().max(1000))
  .refine((record) => Object.keys(record).length <= 50, 'At most 50 entries are allowed')
  .superRefine((record, ctx) => {
    for (const [key, value] of Object.entries(record)) {
      if (isUnsafeEnvOrHeaderValue(key, value)) {
        ctx.addIssue({
          code: 'custom',
          message: `Replace literal secret value at "${key}" with a placeholder template (for example {{${key.toUpperCase()}}}).`,
          path: [key],
        });
      }
    }
  });

const envOrHeadersSchema = z
  .union([envOrHeadersRecordSchema, z.array(nameValueEntrySchema).max(50)])
  .optional();

const safePlainDetailString = (max: number) =>
  z
    .string()
    .max(max)
    .refine(
      (value) => !isKnownSecretLiteral(value) && !hasUrlCredentials(value.trim()),
      'Remove literal secret values or URL credentials.',
    )
    .optional();

const safeCommandString = z
  .string()
  .max(1000)
  .refine(
    (value) => !hasSecretInCommandString(value),
    'Replace literal secret values with a placeholder template (for example {{API_KEY}}).',
  );

const installationDetailsInput = z
  .strictObject({
    buildCommand: safeCommandString.optional(),
    buildContext: safePlainDetailString(500),
    buildRequired: z.boolean().optional(),
    env: envOrHeadersSchema,
    fileName: safePlainDetailString(255),
    gitRepo: publicMcpEndpointSchema.optional(),
    headers: envOrHeadersSchema,
    imageName: safePlainDetailString(255),
    oauth: publicOAuthConfigSchema.nullable().optional(),
    packageName: safePlainDetailString(255),
    remotePackage: safePlainDetailString(255),
    repositoryUrlToClone: publicMcpEndpointSchema.optional(),
    requirementsFile: safePlainDetailString(255),
    runCommandExample: safeCommandString.optional(),
    setupSteps: z.array(safeCommandString).max(30).optional(),
    url: publicMcpEndpointSchema.optional(),
  })
  .superRefine((details, ctx) => {
    if (Buffer.byteLength(JSON.stringify(details)) > MAX_CONFIG_SCHEMA_BYTES) {
      ctx.addIssue({
        code: 'custom',
        message: `installationDetails must be at most ${MAX_CONFIG_SCHEMA_BYTES} bytes`,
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

export type PluginOverrideKey = 'artifacts' | 'cloudEndpoint' | 'deploymentOptions';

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

// Both hops can reach an older server during a rolling upgrade. Only explicit receipts count.
export const getUnconfirmedPluginOverrides = (
  requested: PluginOverrideKey[],
  response: { appliedOverrides?: PluginOverrideKey[] },
) => {
  const applied = response?.appliedOverrides;
  return Array.isArray(applied) ? requested.filter((key) => !applied.includes(key)) : requested;
};

export const publishPluginVersionInputSchema = z.object({
  data: pluginPublishDataSchema,
  identifier: z.string().trim().min(1),
});
