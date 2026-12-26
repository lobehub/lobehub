import { existsSync, lstatSync } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  getRequestedPluginOverrides,
  hasUrlCredentials,
  type PluginOverrideKey,
  publicMcpEndpointSchema,
} from '@lobechat/types/discover/mcpPublish';
import { type Command, InvalidArgumentError } from 'commander';
import pc from 'picocolors';
import { quote } from 'shell-quote';
import writeFileAtomic from 'write-file-atomic';

import { getPersonalTrpcClient } from '../../api/client';
import { CLI_PRIMARY_BIN } from '../../constants/identity';
import { log } from '../../utils/logger';
import { extractGithubAccountName, GITHUB_PRIVATE_REPO_HINT } from './github';
import {
  inspectMcpServer,
  inspectWithSafeDiagnostics,
  type McpInspectionResult,
  parseKeyValueArgs,
} from './introspect';
import {
  discoverProjectMetadata,
  getManifestPath,
  getPublicMetadataUrl,
  getValidHttpUrl,
  isLocalOrPrivateHttpUrl,
  MANIFEST_FILENAME,
  mergeManifestRefresh,
  normalizePluginIdentifier,
  parseGitHubRepository,
  PLUGIN_CATEGORIES,
  type PluginCategory,
  type PluginManifest,
  readExistingManifestIfPresent,
  readPluginManifest,
  validateManifestForPublish,
} from './manifest';
import {
  addMarketOutputOptions,
  emitMarketJson,
  isMarketJsonOutput,
  type MarketOutputOptions,
} from './output';

const DEFAULT_WAIT_TIMEOUT_SECONDS = 120;
const DEFAULT_WAIT_POLL_INTERVAL_MS = 3000;
const PUBLIC_LISTING_BASE_URL = 'https://lobehub.com/mcp';

export interface MarketPublishDeps {
  inspectServer?: typeof inspectMcpServer;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface InitCommandOptions extends MarketOutputOptions {
  category?: string;
  cloudEndpoint?: string;
  description?: string;
  dir?: string;
  env?: string[];
  force?: boolean;
  header?: string[];
  homepage?: string;
  identifier?: string;
  name?: string;
  refresh?: boolean;
  stdio?: string;
  timeout?: string;
  url?: string;
  version?: string;
}

interface PublishCommandOptions extends MarketOutputOptions {
  dir?: string;
  dryRun?: boolean;
  repo?: string;
  timeout?: string;
  wait?: boolean;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });

const collectOption = (value: string, previous: string[] = []): string[] => [...previous, value];

const parsePositiveInt = (value: string, flagName: string): number => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed * 1000 > 2_147_483_647) {
    throw new InvalidArgumentError(`${flagName} must be a positive integer.`);
  }
  return parsed;
};

const formatToolsDiff = (
  before: number,
  after: number,
  added: string[],
  removed: string[],
): string => {
  const deltaParts: string[] = [];
  if (added.length > 0) deltaParts.push(pc.green(`+${added.length}: ${added.join(', ')}`));
  if (removed.length > 0) deltaParts.push(pc.red(`-${removed.length}: ${removed.join(', ')}`));
  const suffix = deltaParts.length > 0 ? ` (${deltaParts.join('; ')})` : '';
  return `tools: ${before} → ${after}${suffix}`;
};

const validateCategoryFlag = (category?: string): PluginCategory | undefined => {
  if (!category) return undefined;
  const trimmed = category.trim();
  if (!(PLUGIN_CATEGORIES as readonly string[]).includes(trimmed)) {
    throw new Error(
      `Invalid --category "${category}". Allowed categories: ${PLUGIN_CATEGORIES.join(', ')}.`,
    );
  }
  return trimmed as PluginCategory;
};

const validatePublicEndpointFlag = (value?: string): string | undefined => {
  if (value === undefined) return undefined;
  const result = publicMcpEndpointSchema.safeParse(value);
  if (!result.success)
    throw new Error(`Invalid --cloud-endpoint. ${result.error.issues[0].message}`);
  return result.data;
};

const stripUndefinedFields = <T extends Record<string, unknown>>(obj: T): T =>
  Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined)) as T;

const assertServerAppliedOverrides = (requested: PluginOverrideKey[], response: unknown): void => {
  if (requested.length === 0) return;
  const rawApplied = (response as { appliedOverrides?: unknown } | null)?.appliedOverrides;
  const applied = Array.isArray(rawApplied) ? new Set(rawApplied) : new Set();
  const missing = requested.filter((key) => !applied.has(key));
  if (missing.length > 0) {
    throw new Error(
      `The server responded without confirming manifest override(s): ${missing.join(', ')}. ` +
        'It may be running an older version that silently ignored these fields ' +
        '(other manifest fields may already have been written). Upgrade the server and retry.',
    );
  }
};

export function registerMarketMcpPublishCommands(mcp: Command, deps: MarketPublishDeps = {}): void {
  const runIntrospect = deps.inspectServer ?? inspectMcpServer;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_WAIT_POLL_INTERVAL_MS;
  const sleep = deps.sleep ?? defaultSleep;

  // ── init ──────────────────────────────────────────────

  addMarketOutputOptions(
    mcp
      .command('init')
      .description(
        `Generate or refresh ${MANIFEST_FILENAME} from project metadata and optional live MCP introspection`,
      )
      .option('--dir <path>', 'Plugin directory (default: current directory)')
      .option('--stdio <command>', 'Start and inspect a local stdio MCP server')
      .option('--url <url>', 'Inspect a Streamable HTTP MCP server')
      .option(
        '--env <KEY=VALUE>',
        'Environment variable for --stdio introspection (repeatable; never saved to manifest)',
        collectOption,
      )
      .option(
        '--header <Name: Value>',
        'HTTP header for --url introspection (repeatable; never saved to manifest)',
        collectOption,
      )
      .option(
        '--cloud-endpoint <url>',
        'Public Streamable HTTP MCP endpoint URL to store in manifest',
      )
      .option('--identifier <id>', 'Marketplace plugin identifier')
      .option('--name <name>', 'Display name for the plugin')
      .option('--description <text>', 'Short plugin description')
      .option('--version <semver>', 'Plugin version')
      .option('--category <category>', 'Marketplace category')
      .option('--homepage <url>', 'Project homepage URL')
      .option(
        '--refresh',
        `Refresh capabilities/version in an existing ${MANIFEST_FILENAME} while keeping hand-edited fields`,
      )
      .option('--force', `Overwrite an existing ${MANIFEST_FILENAME} from scratch`)
      .option('--timeout <seconds>', 'Timeout for live MCP introspection in seconds', '30'),
  ).action(async (options: InitCommandOptions) => {
    try {
      if (options.stdio && options.url) {
        throw new Error('Provide at most one MCP connection: --stdio <command> or --url <url>.');
      }
      if (options.refresh && options.force) {
        throw new Error('Cannot combine --refresh and --force. Choose one.');
      }

      const jsonMode = isMarketJsonOutput(options);
      const writeNotice = jsonMode ? console.error : console.log;

      const directory = path.resolve(options.dir || process.cwd());
      const directoryStats = await stat(directory).catch(() => undefined);
      if (!directoryStats?.isDirectory()) {
        throw new Error(`Plugin directory not found: ${directory}`);
      }

      const manifestPath = getManifestPath(directory);
      const existing = options.force ? undefined : await readExistingManifestIfPresent(directory);
      const publishHint = quote([
        CLI_PRIMARY_BIN,
        'market',
        'mcp',
        'publish',
        '--dry-run',
        ...(options.dir ? ['--dir', directory] : []),
      ]);
      if (
        options.refresh &&
        existing?.cloudEndpoint &&
        hasUrlCredentials(existing.cloudEndpoint) &&
        !options.cloudEndpoint
      ) {
        throw new Error(
          'Remove credentials from the saved cloudEndpoint or specify a public --cloud-endpoint.',
        );
      }

      if (options.refresh && !existing) {
        throw new Error(
          `${manifestPath} does not exist yet. Run \`${CLI_PRIMARY_BIN} market mcp init\` without --refresh first.`,
        );
      }
      if (existing && !options.refresh) {
        throw new Error(
          `${manifestPath} already exists. Use --refresh to update tools/version while preserving your edits, or --force to regenerate from scratch.`,
        );
      }

      const env = parseKeyValueArgs(options.env, '=', '--env');
      const headers = parseKeyValueArgs(options.header, ':', '--header');
      const explicitCategory = validateCategoryFlag(options.category);
      const explicitCloudEndpoint = validatePublicEndpointFlag(options.cloudEndpoint);
      const explicitHomepage = options.homepage
        ? (() => {
            const valid = getPublicMetadataUrl(options.homepage);
            if (!valid)
              throw new Error(`Invalid --homepage. Expected an HTTP(S) URL without credentials.`);
            return valid;
          })()
        : undefined;

      let inspectUrl: string | undefined;
      let publicInspectUrl: string | undefined;
      const warnings: string[] = [];

      if (options.url) {
        const validUrl = getValidHttpUrl(options.url);
        if (!validUrl) {
          throw new Error(`Invalid --url. Expected an http or https URL.`);
        }
        inspectUrl = validUrl;
        if (hasUrlCredentials(validUrl)) {
          warnings.push(
            'Skipped saving a URL with credentials. Use --cloud-endpoint to provide a public URL.',
          );
        } else if (isLocalOrPrivateHttpUrl(validUrl)) {
          warnings.push(
            `Skipped writing local/private URL to "cloudEndpoint". Pass --cloud-endpoint <publicUrl> if you host a public endpoint.`,
          );
        } else {
          publicInspectUrl = validUrl;
        }
      }

      const timeoutSeconds = parsePositiveInt(options.timeout ?? '30', '--timeout');
      const projectPromise = discoverProjectMetadata(directory);

      let inspection: McpInspectionResult | undefined;
      if (options.stdio || inspectUrl) {
        writeNotice(`Inspecting MCP server via ${options.stdio ? 'stdio' : 'Streamable HTTP'}...`);
        inspection = await inspectWithSafeDiagnostics(runIntrospect, {
          directory,
          env: Object.keys(env).length > 0 ? env : undefined,
          headers: Object.keys(headers).length > 0 ? headers : undefined,
          stdio: options.stdio,
          timeoutMs: timeoutSeconds * 1000,
          url: inspectUrl,
        });

        if (inspection.authBlocked) {
          const hadHeaders = Object.keys(headers).length > 0;
          warnings.push(
            hadHeaders
              ? `Remote MCP server rejected the supplied --header credentials (401/403). Skipped live tool discovery.`
              : `Remote MCP server requires authentication (401/403). Skipped live tool discovery. Re-run with \`--refresh --url <endpoint> --header "Authorization: Bearer <token>"\` to populate tools (headers are never written to ${MANIFEST_FILENAME}).`,
          );
        }
      } else {
        warnings.push(
          `No --stdio or --url passed; skipped live tool discovery. Run \`${CLI_PRIMARY_BIN} market mcp init --refresh --stdio "<cmd>"\` or \`--url <endpoint>\` to discover tools.`,
        );
      }

      const project = await projectPromise;
      const serverInfo = inspection?.serverInfo;
      const introspectedCapabilities = Boolean(inspection && !inspection.authBlocked);

      if (options.refresh && existing) {
        const detectedVersion =
          options.version?.trim() ||
          (inspection?.authBlocked ? undefined : serverInfo?.version?.trim() || project.version);
        const { diff, manifest } = mergeManifestRefresh(existing, {
          category: explicitCategory,
          cloudEndpoint:
            explicitCloudEndpoint ??
            (existing.cloudEndpoint === undefined ? publicInspectUrl : undefined),
          description: options.description?.trim(),
          homepage: explicitHomepage,
          identifier: options.identifier?.trim()
            ? normalizePluginIdentifier(options.identifier)
            : undefined,
          name: options.name?.trim(),
          prompts: introspectedCapabilities ? inspection!.prompts : undefined,
          resources: introspectedCapabilities ? inspection!.resources : undefined,
          tools: introspectedCapabilities ? inspection!.tools : undefined,
          version: detectedVersion,
        });

        await writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

        if (jsonMode) {
          emitMarketJson(
            {
              action: 'refreshed',
              authBlocked: Boolean(inspection?.authBlocked),
              diff,
              manifest,
              path: manifestPath,
              sources: project.sources,
              warnings,
            },
            options,
          );
          return;
        }

        console.log(`${pc.green('✓')} Refreshed ${manifestPath}`);
        if (diff.versionFrom !== diff.versionTo) {
          console.log(`  version: ${diff.versionFrom} → ${pc.bold(diff.versionTo ?? '')}`);
        }
        if (introspectedCapabilities) {
          console.log(
            `  ${formatToolsDiff(diff.toolsBefore, diff.toolsAfter, diff.addedTools, diff.removedTools)}`,
          );
          console.log(
            `  resources: ${diff.resourcesBefore} → ${diff.resourcesAfter}, prompts: ${diff.promptsBefore} → ${diff.promptsAfter}`,
          );
        }
        for (const warning of warnings) {
          console.log(`${pc.yellow('!')} ${warning}`);
        }
        console.log(`\nNext step: run \`${publishHint}\` to verify before publishing.`);
        return;
      }

      // Fresh generation
      const identifierSource =
        options.identifier?.trim() ||
        (project.github ? `${project.github.owner}-${project.github.repo}` : undefined) ||
        project.serverRegistryName ||
        project.packageName ||
        serverInfo?.name;
      const identifier = identifierSource ? normalizePluginIdentifier(identifierSource) : '';
      if (!identifier) {
        throw new Error(
          'Could not infer a valid "identifier". Pass --identifier <id> or configure a GitHub remote / package.json / server.json.',
        );
      }

      const name =
        options.name?.trim() ||
        serverInfo?.title?.trim() ||
        project.name ||
        serverInfo?.name?.trim() ||
        identifier;

      const description =
        options.description?.trim() || serverInfo?.description?.trim() || project.description;
      if (!description) {
        warnings.push(
          `Could not infer "description". Add a non-empty "description" to ${MANIFEST_FILENAME} (or pass --description) before publishing.`,
        );
      }

      const version =
        options.version?.trim() || serverInfo?.version?.trim() || project.version || '0.1.0';
      const cloudEndpoint = explicitCloudEndpoint ?? publicInspectUrl ?? project.cloudEndpoint;
      const homepage =
        explicitHomepage || getPublicMetadataUrl(serverInfo?.websiteUrl) || project.homepage;
      const icon =
        serverInfo?.icons?.find(({ src }) => src && !hasUrlCredentials(src))?.src || project.icon;

      const manifest: PluginManifest = stripUndefinedFields({
        author: project.author,
        authorUrl: project.authorUrl,
        category: explicitCategory,
        cloudEndpoint,
        description,
        homepage,
        icon,
        identifier,
        name,
        prompts: inspection?.prompts ?? [],
        resources: inspection?.resources ?? [],
        tags: project.tags,
        tools: inspection?.tools ?? [],
        version,
      });

      const content = `${JSON.stringify(manifest, null, 2)}\n`;
      const previous = options.force
        ? lstatSync(manifestPath, { throwIfNoEntry: false })
        : undefined;
      if (previous) {
        // write-file-atomic resolves symlinks, so only replace a regular manifest.
        if (!previous.isFile()) {
          throw new Error(`Cannot overwrite ${manifestPath}. Expected a regular file.`);
        }
        await writeFileAtomic(manifestPath, content, 'utf8');
      } else {
        await writeFile(manifestPath, content, { flag: 'wx' });
      }

      if (jsonMode) {
        emitMarketJson(
          {
            action: 'created',
            authBlocked: Boolean(inspection?.authBlocked),
            manifest,
            path: manifestPath,
            sources: project.sources,
            warnings,
          },
          options,
        );
        return;
      }

      console.log(`${pc.green('✓')} Generated ${manifestPath}`);
      if (project.sources.length > 0) {
        console.log(pc.dim(`  Metadata sources: ${project.sources.join(', ')}`));
      }
      console.log(
        `  identifier: ${pc.bold(manifest.identifier)}, version: ${pc.bold(manifest.version)}`,
      );
      if (manifest.cloudEndpoint) {
        console.log(`  cloudEndpoint: ${manifest.cloudEndpoint}`);
      }
      if (introspectedCapabilities) {
        console.log(
          `  Discovered ${(manifest.tools ?? []).length} tool(s), ${(manifest.resources ?? []).length} resource(s), and ${(manifest.prompts ?? []).length} prompt(s).`,
        );
      }
      for (const warning of warnings) {
        console.log(`${pc.yellow('!')} ${warning}`);
      }
      console.log(`\nNext step: review ${MANIFEST_FILENAME}, then run \`${publishHint}\`.`);
    } catch (error) {
      log.error(`MCP init failed: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });

  // ── publish (unified first publish + version update) ──

  addMarketOutputOptions(
    mcp
      .command('publish [gitUrl]')
      .description(
        `Publish a new MCP plugin or push a version/metadata update from ${MANIFEST_FILENAME}`,
      )
      .option(
        '--dir <path>',
        `Directory containing ${MANIFEST_FILENAME} (default: current directory)`,
      )
      .option('--repo <gitUrl>', 'GitHub repository URL (auto-detected from git remote if omitted)')
      .option('--dry-run', 'Run full local preflight and ownership check without publishing')
      .option('--wait', 'Wait for Market listing status to become published after submitting')
      .option(
        '--timeout <seconds>',
        'Max seconds to wait when --wait is set',
        String(DEFAULT_WAIT_TIMEOUT_SECONDS),
      ),
  ).action(async (gitUrlArg: string | undefined, options: PublishCommandOptions) => {
    try {
      const jsonMode = isMarketJsonOutput(options);
      const writeNotice = jsonMode ? console.error : console.log;
      const timeoutSeconds = parsePositiveInt(
        options.timeout ?? String(DEFAULT_WAIT_TIMEOUT_SECONDS),
        '--timeout',
      );

      if (gitUrlArg && options.repo) {
        const a = parseGitHubRepository(gitUrlArg)?.url ?? gitUrlArg.trim();
        const b = parseGitHubRepository(options.repo)?.url ?? options.repo.trim();
        if (a !== b) {
          throw new Error(`Conflicting repository URLs. Pass only one.`);
        }
      }

      const directory = path.resolve(options.dir || process.cwd());
      const manifestPath = getManifestPath(directory);
      if (!existsSync(manifestPath)) {
        throw new Error(
          `${MANIFEST_FILENAME} not found in ${directory}. Run \`${CLI_PRIMARY_BIN} market mcp init\` first.`,
        );
      }

      const [rawManifest, project] = await Promise.all([
        readPluginManifest(directory),
        discoverProjectMetadata(directory),
      ]);

      const client = await getPersonalTrpcClient();
      const ownPlugins = await client.market.mcp.listOwnPlugins.query();
      if (!ownPlugins.supportsPublishing) {
        throw new Error(
          'This server does not support MCP publishing yet. Please upgrade the server or retry after deployment.',
        );
      }
      const requestedOverrides = getRequestedPluginOverrides(rawManifest);
      if (
        requestedOverrides.length > 0 &&
        !(ownPlugins as { supportsManifestOverrides?: boolean }).supportsManifestOverrides
      ) {
        throw new Error(
          `This server does not support manifest overrides (${requestedOverrides.join(', ')}) yet. ` +
            'Upgrade the server before applying these fields.',
        );
      }
      const identifier =
        typeof rawManifest.identifier === 'string' ? rawManifest.identifier.trim() : '';
      const ownedPlugin = ownPlugins.data.find((p) => p.identifier === identifier);
      // The ownership response does not expose a repository binding. An update
      // is keyed solely by identifier, so a repository argument cannot be verified.
      if (ownedPlugin && (gitUrlArg !== undefined || options.repo !== undefined)) {
        throw new Error(
          `Cannot verify the repository for owned plugin "${identifier}". Confirm the existing listing, then omit the repository argument and --repo to update it.`,
        );
      }
      const mode: 'first' | 'update' = ownedPlugin ? 'update' : 'first';

      const rawGitUrl = gitUrlArg || options.repo || project.github?.url;
      const parsedGitRepo = rawGitUrl ? parseGitHubRepository(rawGitUrl) : undefined;
      const resolvedGitUrl = parsedGitRepo?.url ?? rawGitUrl;

      const validation = validateManifestForPublish(rawManifest, {
        gitUrl: resolvedGitUrl,
        mode,
      });

      if (!validation.payload) {
        log.error(`Preflight validation failed (${validation.errors.length} issue(s)):`);
        for (const err of validation.errors) {
          console.error(`  ${pc.red('✗')} ${err}`);
        }
        process.exit(1);
      }

      const { payload } = validation;
      const manifest =
        payload.mode === 'first'
          ? payload.input
          : { ...payload.input.data, identifier: payload.input.identifier };

      // For first publication, verify GitHub connection before consuming Market's rate limit.
      let githubUsername: string | undefined;
      if (mode === 'first') {
        const ghStatus = await client.market.mcp.getGithubStatus.query();
        if (!ghStatus.connected) {
          log.error(
            `GitHub account is not connected. Run \`${CLI_PRIMARY_BIN} market github connect\` first, then re-run \`${CLI_PRIMARY_BIN} market mcp publish\`.`,
          );
          process.exit(1);
        }
        githubUsername = extractGithubAccountName(ghStatus);
      }

      const previousVersion = ownedPlugin?.latestVersion ?? null;
      const toolsCount = Array.isArray(manifest.tools) ? manifest.tools.length : 0;
      const resourcesCount = Array.isArray(manifest.resources) ? manifest.resources.length : 0;
      const promptsCount = Array.isArray(manifest.prompts) ? manifest.prompts.length : 0;

      if (options.dryRun) {
        const summary = {
          capabilities: {
            prompts: promptsCount,
            resources: resourcesCount,
            tools: toolsCount,
          },
          category: manifest.category ?? null,
          cloudEndpoint: manifest.cloudEndpoint ?? null,
          dryRun: true as const,
          githubUsername: githubUsername ?? null,
          gitUrl: mode === 'first' ? (resolvedGitUrl ?? null) : null,
          identifier: manifest.identifier,
          mode,
          previousStatus: ownedPlugin?.status ?? null,
          previousVersion,
          version: manifest.version,
          warnings: validation.warnings,
        };

        if (jsonMode) {
          emitMarketJson(summary, options);
          return;
        }

        console.log(`${pc.green('✓')} Preflight passed (dry run — nothing published)`);
        console.log(
          `  Action: ${pc.bold(mode === 'first' ? 'First publication' : previousVersion === manifest.version ? `Update existing version (${manifest.version})` : `Publish new version (${previousVersion ?? 'none'} → ${manifest.version})`)}`,
        );
        console.log(`  Plugin: ${pc.bold(manifest.identifier)} (${manifest.name})`);
        if (mode === 'first' && resolvedGitUrl) {
          console.log(
            `  Repository: ${resolvedGitUrl}${githubUsername ? ` (GitHub: ${githubUsername})` : ''}`,
          );
        }
        if (manifest.cloudEndpoint) {
          console.log(`  Cloud endpoint: ${manifest.cloudEndpoint}`);
        } else if (manifest.cloudEndpoint === null) {
          console.log(`  Cloud endpoint: (cleared)`);
        }
        if (requestedOverrides.length > 0) {
          console.log(`  Overrides: ${requestedOverrides.join(', ')}`);
        }
        console.log(
          `  Capabilities: ${toolsCount} tool(s), ${resourcesCount} resource(s), ${promptsCount} prompt(s)`,
        );
        for (const warning of validation.warnings) {
          console.log(`${pc.yellow('!')} ${warning}`);
        }
        console.log(`\nRun the same command without --dry-run to submit.`);
        return;
      }

      for (const warning of validation.warnings) {
        writeNotice(`${pc.yellow('!')} ${warning}`);
      }

      let publishResult: Record<string, unknown>;
      let workflowRunId: string | undefined;

      if (payload.mode === 'first') {
        const created = await client.market.mcp.publishPlugin.mutate(payload.input);
        assertServerAppliedOverrides(requestedOverrides, created);
        publishResult = { ...created, mode: 'first' };
        workflowRunId = created.workflowRunId;

        if (!jsonMode) {
          console.log(
            `${pc.green('✓')} Submitted ${pc.bold(`${created.identifier}@${created.version}`)} (${created.parsedUrl.fullName}) for processing`,
          );
          if (created.workflowRunId) {
            console.log(`  Enrichment run: ${created.workflowRunId}`);
          }
        }
      } else {
        const updated = await client.market.mcp.publishPluginVersion.mutate(payload.input);
        assertServerAppliedOverrides(requestedOverrides, updated);
        publishResult = { ...updated, mode: 'update', previousVersion };

        if (!jsonMode) {
          if (updated.action === 'updated') {
            console.log(
              `${pc.green('✓')} Updated ${pc.bold(`${updated.identifier}@${updated.version}`)} (merged into existing version)`,
            );
          } else {
            console.log(
              `${pc.green('✓')} Published ${pc.bold(updated.identifier)} (${previousVersion ?? 'none'} → ${pc.bold(updated.version)})`,
            );
          }
          console.log(`  Listing URL: ${PUBLIC_LISTING_BASE_URL}/${updated.identifier}`);
        }
      }

      if (!options.wait) {
        if (jsonMode) {
          emitMarketJson(publishResult, options);
        } else if (mode === 'first') {
          console.log(
            pc.dim(
              `\nRepository enrichment runs asynchronously. Check status with \`${CLI_PRIMARY_BIN} market mcp list\` or pass \`--wait\` next time.`,
            ),
          );
        }
        return;
      }

      // --wait polling
      writeNotice(`Waiting up to ${timeoutSeconds}s for listing status to become "published"...`);
      const deadline = Date.now() + timeoutSeconds * 1000;
      let latestStatus: string | undefined;

      while (true) {
        const beforeSleep = deadline - Date.now();
        if (beforeSleep <= 0) break;
        await sleep(Math.min(pollIntervalMs, beforeSleep));
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), remaining);
        try {
          const refreshed = await client.market.mcp.listOwnPlugins.query(undefined, {
            signal: controller.signal,
          });
          if (controller.signal.aborted || Date.now() >= deadline) break;
          const entry = refreshed.data.find((p) => p.identifier === manifest.identifier);
          if (entry) {
            latestStatus = entry.status;
            if (entry.status === 'published') {
              if (jsonMode) {
                emitMarketJson(
                  {
                    ...publishResult,
                    wait: { reachedPublished: true, status: entry.status },
                  },
                  options,
                );
                return;
              }
              console.log(
                `${pc.green('✓')} Listing ${pc.bold(manifest.identifier)} is now ${pc.green('published')}: ${PUBLIC_LISTING_BASE_URL}/${manifest.identifier}`,
              );
              return;
            }
          }
        } catch {
          if (controller.signal.aborted) break;
          // A failed read cannot establish the listing's current status.
          latestStatus = undefined;
        } finally {
          clearTimeout(timer);
        }
      }

      if (jsonMode) {
        emitMarketJson(
          {
            ...publishResult,
            wait: {
              reachedPublished: false,
              status: latestStatus ?? 'unknown',
              timeoutSeconds,
              ...(workflowRunId ? { workflowRunId } : {}),
            },
          },
          options,
        );
      } else {
        log.error(
          `Timed out after ${timeoutSeconds}s waiting to confirm "${manifest.identifier}". Last observed status: ${latestStatus ?? 'unknown'}.`,
        );
        console.error(
          '\nNext steps:\n' +
            `  1. Check current status: ${CLI_PRIMARY_BIN} market mcp list\n` +
            (workflowRunId ? `  2. Enrichment run ID: ${workflowRunId}\n` : '') +
            `  3. If enrichment has finished but status stays "not_validated", try: ${CLI_PRIMARY_BIN} market mcp republish ${manifest.identifier}`,
        );
      }
      process.exit(1);
    } catch (error) {
      const message = (error as Error)?.message ?? String(error);
      log.error(`Publish failed: ${message}`);

      if (/github account|push access/i.test(message)) {
        console.error(
          `\nVerify your GitHub publisher connection with \`${CLI_PRIMARY_BIN} market github status\` (or connect/switch accounts via \`${CLI_PRIMARY_BIN} market github connect --force\`).`,
        );
        if (/push access/i.test(message)) {
          console.error(GITHUB_PRIVATE_REPO_HINT);
        }
      } else if (/another repository|claimed by another|already published/i.test(message)) {
        console.error(
          `\nIf this listing already exists under your repository, claim it first with \`${CLI_PRIMARY_BIN} market mcp claim <identifier>\`.`,
        );
      } else if (/too many|rate limit/i.test(message)) {
        console.error(
          `\nUse \`${CLI_PRIMARY_BIN} market mcp publish --dry-run\` to verify changes locally before retrying.`,
        );
      }
      process.exit(1);
    }
  });
}
