import fs from 'node:fs';

import type { Command } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../api/client';
import { registerCommandWithAliases } from '../utils/commandAlias';
import { confirm, formatTimestamp, outputJson, printTable, truncate } from '../utils/format';
import { log } from '../utils/logger';

// ── Memory Categories & Enum Values ─────────────────────────

const CATEGORIES = ['identity', 'activity', 'context', 'preference'] as const;
type Category = (typeof CATEGORIES)[number];

const IDENTITY_TYPES = ['professional', 'personal', 'demographic'] as const;
type IdentityType = (typeof IDENTITY_TYPES)[number];

const RELATIONSHIPS = [
  'self',
  'father',
  'mother',
  'son',
  'daughter',
  'brother',
  'sister',
  'sibling',
  'husband',
  'wife',
  'spouse',
  'partner',
  'couple',
  'friend',
  'colleague',
  'coworker',
  'classmate',
  'mentor',
  'mentee',
  'manager',
  'teammate',
  'grandfather',
  'grandmother',
  'grandson',
  'granddaughter',
  'uncle',
  'aunt',
  'nephew',
  'niece',
  'other',
] as const;
type Relationship = (typeof RELATIONSHIPS)[number];

const CONTEXT_STATUSES = [
  'planned',
  'ongoing',
  'completed',
  'aborted',
  'on_hold',
  'cancelled',
] as const;
type ContextStatus = (typeof CONTEXT_STATUSES)[number];

const MERGE_STRATEGIES = ['merge', 'replace'] as const;
type MergeStrategy = (typeof MERGE_STRATEGIES)[number];

const CATEGORY_PLURALS: Record<Category, 'activities' | 'contexts' | 'identities' | 'preferences'> =
  {
    activity: 'activities',
    context: 'contexts',
    identity: 'identities',
    preference: 'preferences',
  };

const CATEGORY_ID_KEYS: Record<
  Category,
  'activityId' | 'contextId' | 'identityId' | 'preferenceId'
> = {
  activity: 'activityId',
  context: 'contextId',
  identity: 'identityId',
  preference: 'preferenceId',
};

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function isValidCategory(value: string): value is Category {
  return (CATEGORIES as readonly string[]).includes(value);
}

function assertValidCategory(category: string): category is Category {
  if (isValidCategory(category)) return true;

  if (category === 'experience') {
    log.error(
      `Invalid category: experience. "experience" is deprecated (use "lh skill" instead). Must be one of: ${CATEGORIES.join(', ')}`,
    );
  } else {
    log.error(`Invalid category: ${category}. Must be one of: ${CATEGORIES.join(', ')}`);
  }
  process.exit(1);
  return false;
}

function parseScoreOption(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`Invalid ${flagName}: "${raw}". Must be a number between 0 and 1.`);
  }
  return value;
}

function parsePositiveIntOption(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid ${flagName}: "${raw}". Must be a positive integer.`);
  }
  return value;
}

function parseEnumOption<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  flagName: string,
): T | undefined {
  if (raw === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(raw)) {
    throw new Error(`Invalid ${flagName}: "${raw}". Must be one of: ${allowed.join(', ')}`);
  }
  return raw as T;
}

function outputJsonFields(data: unknown, jsonOption: string | boolean) {
  const fields = typeof jsonOption === 'string' ? jsonOption : undefined;
  outputJson(data, fields);
}

function printMemoryListSection(category: Category, items: any[]) {
  console.log();
  console.log(pc.bold(pc.cyan(`── ${capitalize(category)} (${items.length}) ──`)));

  const rows = items.map((item: any) => {
    const desc =
      item.description ||
      item.narrative ||
      item.title ||
      item.conclusionDirectives ||
      item.content ||
      '';
    return [
      item.id || '',
      truncate(item.type || item.role || item.status || item.currentStatus || '', 20),
      truncate(desc, 60),
    ];
  });

  printTable(rows, ['ID', 'TYPE/STATUS', 'DESCRIPTION']);
}

function printMemoryDetail(category: Category, id: string, detail: Record<string, any>) {
  const memory = detail.memory ?? {};
  const layerItem = detail[category] ?? {};

  const headline = layerItem.title || memory.title || `${capitalize(category)} Memory`;
  console.log(pc.bold(headline));
  console.log();
  console.log(`  ID:       ${layerItem.id || id}`);
  if (memory.id) console.log(`  MemoryID: ${memory.id}`);
  console.log(`  Category: ${category}`);

  const typeValue = layerItem.type || memory.memoryType;
  if (typeValue) console.log(`  Type:     ${typeValue}`);

  const statusValue = layerItem.status || layerItem.currentStatus;
  if (statusValue) console.log(`  Status:   ${statusValue}`);

  switch (category) {
    case 'identity': {
      if (layerItem.role) console.log(`  Role:     ${layerItem.role}`);
      if (layerItem.relationship) console.log(`  Relation: ${layerItem.relationship}`);
      if (layerItem.episodicDate) {
        console.log(`  Date:     ${formatTimestamp(layerItem.episodicDate)}`);
      }
      if (layerItem.description) console.log(`  Desc:     ${layerItem.description}`);
      break;
    }
    case 'activity': {
      if (layerItem.startsAt) console.log(`  Starts:   ${formatTimestamp(layerItem.startsAt)}`);
      if (layerItem.endsAt) console.log(`  Ends:     ${formatTimestamp(layerItem.endsAt)}`);
      if (layerItem.timezone) console.log(`  Timezone: ${layerItem.timezone}`);
      if (layerItem.narrative) console.log(`  Story:    ${layerItem.narrative}`);
      if (layerItem.notes) console.log(`  Notes:    ${layerItem.notes}`);
      if (layerItem.feedback) console.log(`  Feedback: ${layerItem.feedback}`);
      break;
    }
    case 'context': {
      if (layerItem.scoreImpact !== null && layerItem.scoreImpact !== undefined) {
        console.log(`  Impact:   ${layerItem.scoreImpact}`);
      }
      if (layerItem.scoreUrgency !== null && layerItem.scoreUrgency !== undefined) {
        console.log(`  Urgency:  ${layerItem.scoreUrgency}`);
      }
      if (layerItem.description) console.log(`  Desc:     ${layerItem.description}`);
      if (layerItem.now) console.log(`  Now:      ${layerItem.now}`);
      break;
    }
    case 'preference': {
      if (layerItem.scorePriority !== null && layerItem.scorePriority !== undefined) {
        console.log(`  Priority: ${layerItem.scorePriority}`);
      }
      if (layerItem.conclusionDirectives) {
        console.log(`  Rule:     ${layerItem.conclusionDirectives}`);
      }
      if (layerItem.suggestions) {
        const formatted = Array.isArray(layerItem.suggestions)
          ? layerItem.suggestions.join('; ')
          : layerItem.suggestions;
        console.log(`  Tips:     ${formatted}`);
      }
      break;
    }
  }

  const tags: string[] =
    Array.isArray(layerItem.tags) && layerItem.tags.length > 0
      ? layerItem.tags
      : Array.isArray(memory.tags)
        ? memory.tags
        : [];
  if (tags.length > 0) console.log(`  Tags:     ${tags.join(', ')}`);

  if (
    memory.summary &&
    memory.summary !== layerItem.description &&
    memory.summary !== layerItem.narrative
  ) {
    console.log(`  Summary:  ${memory.summary}`);
  }
  if (memory.details) console.log(`  Details:  ${memory.details}`);

  const createdAt = layerItem.createdAt || memory.createdAt;
  const updatedAt = layerItem.updatedAt || memory.updatedAt;
  if (createdAt) console.log(`  Created:  ${formatTimestamp(createdAt)}`);
  if (updatedAt) console.log(`  Updated:  ${formatTimestamp(updatedAt)}`);
}

// ── Registration ────────────────────────────────────────────

export function registerMemoryCommand(program: Command) {
  const memory = program.command('memory').description('Manage user memories');

  // ── list ──────────────────────────────────────────────

  memory
    .command('list')
    .description('List memories by category')
    .argument('[category]', `Memory category: ${CATEGORIES.join(', ')} (default: all)`)
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (category: string | undefined, options: { json?: string | boolean }) => {
      if (category && !assertValidCategory(category)) return;

      const client = await getTrpcClient();
      const categoriesToFetch = category ? [category as Category] : [...CATEGORIES];
      const allResults: Record<string, any[]> = {};

      for (const cat of categoriesToFetch) {
        allResults[cat] = await fetchCategory(client, cat);
      }

      if (options.json !== undefined) {
        outputJsonFields(category ? allResults[category] : allResults, options.json);
        return;
      }

      for (const [cat, items] of Object.entries(allResults)) {
        if (!Array.isArray(items) || items.length === 0) {
          if (category) console.log(`No ${cat} memories found.`);
          continue;
        }

        printMemoryListSection(cat as Category, items);
      }
    });

  // ── view (hidden alias: get) ──────────────────────────

  registerCommandWithAliases(
    memory,
    'view <category> <id>',
    (cmd) =>
      cmd
        .description(`View a memory entry (${CATEGORIES.join(', ')})`)
        .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
        .action(async (category: string, id: string, options: { json?: string | boolean }) => {
          if (!assertValidCategory(category)) return;

          const client = await getTrpcClient();
          const detail = await (client.userMemories as any).getMemoryDetail.query({
            id,
            layer: category,
          });

          if (!detail) {
            log.error(`Memory not found: ${category}/${id}`);
            process.exit(1);
            return;
          }

          if (options.json !== undefined) {
            outputJsonFields(detail, options.json);
            return;
          }

          printMemoryDetail(category, id, detail);
        }),
    [{ nameAndArgs: 'get <category> <id>' }],
  );

  // ── search ────────────────────────────────────────────

  memory
    .command('search <query>')
    .description('Search memories semantically across categories')
    .option('-c, --category <category>', `Filter by category (${CATEGORIES.join(', ')})`)
    .option('-n, --limit <n>', 'Maximum results per category')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      async (
        query: string,
        options: { category?: string; json?: string | boolean; limit?: string },
      ) => {
        if (options.category && !assertValidCategory(options.category)) return;

        let limit: number | undefined;
        try {
          limit = parsePositiveIntOption(options.limit, '--limit');
        } catch (error: any) {
          log.error(error.message);
          process.exit(1);
          return;
        }

        const client = await getTrpcClient();
        // Explicitly request all four layers when unfiltered so the server's
        // default medium-effort cap does not clamp `contexts` to 0.
        const input: Record<string, any> = {
          layers: options.category ? [options.category] : [...CATEGORIES],
          queries: [query],
        };

        if (limit !== undefined) {
          if (options.category) {
            const plural = CATEGORY_PLURALS[options.category as Category];
            input.topK = { [plural]: limit };
          } else {
            input.topK = {
              activities: limit,
              contexts: limit,
              identities: limit,
              preferences: limit,
            };
          }
        }

        const result = await (client.userMemories as any).searchMemory.query(input);

        if (options.json !== undefined) {
          outputJsonFields(result, options.json);
          return;
        }

        const categoriesToShow: Category[] = options.category
          ? [options.category as Category]
          : [...CATEGORIES];

        let printed = false;
        for (const cat of categoriesToShow) {
          const items = result?.[CATEGORY_PLURALS[cat]];
          if (!Array.isArray(items) || items.length === 0) continue;
          printed = true;
          printMemoryListSection(cat, items);
        }

        if (!printed) {
          console.log('No matching memories found.');
        }
      },
    );

  // ── create ────────────────────────────────────────────

  memory
    .command('create [category]')
    .description(`Create a memory entry (${CATEGORIES.join(', ')}; default: identity)`)
    .option('-t, --title <title>', 'Memory title')
    .option('--summary <summary>', 'Concise memory summary')
    .option('--details <details>', 'Detailed notes')
    .option('--memory-category <cat>', 'Memory domain category (e.g. work, personal)')
    .option(
      '--type <type>',
      'Entry type (identity: professional|personal|demographic; others: subtype)',
    )
    .option('--role <role>', 'Role (for identity)')
    .option('--relationship <rel>', 'Relationship (for identity, default: self)')
    .option('-d, --description <desc>', 'Description (for identity/context, or fallback content)')
    .option('--episodic-date <date>', 'Episodic date in ISO format (for identity)')
    .option('--confidence <score>', 'Confidence score 0-1 (for identity, default: 1)')
    .option('--narrative <text>', 'Narrative (for activity)')
    .option('--notes <text>', 'Notes (for activity)')
    .option('--feedback <text>', 'Feedback (for activity)')
    .option('--status <status>', 'Status (for activity/context)')
    .option('--starts-at <date>', 'Start time in ISO format (for activity)')
    .option('--ends-at <date>', 'End time in ISO format (for activity)')
    .option('--timezone <tz>', 'IANA timezone (for activity)')
    .option('--impact <score>', 'Impact score 0-1 (for context, default: 0.5)')
    .option('--urgency <score>', 'Urgency score 0-1 (for context, default: 0.5)')
    .option('--directives <text>', 'Conclusion directives (for preference)')
    .option('--suggestions <suggestions...>', 'Follow-up suggestions (for preference)')
    .option('--priority <score>', 'Priority score 0-1 (for preference, default: 0.5)')
    .option('--tags <tags...>', 'Tags')
    .option('--labels <labels...>', 'Extracted labels')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (rawCategory: string | undefined, options: Record<string, any>) => {
      const category = rawCategory ?? 'identity';
      if (!assertValidCategory(category)) return;

      let payload: Record<string, any>;
      try {
        payload = buildCreatePayload(category, options);
      } catch (error: any) {
        log.error(error.message);
        process.exit(1);
        return;
      }

      const client = await getTrpcClient();
      const router = client.userMemories as any;
      const mutationName = `toolAdd${capitalize(category)}Memory`;

      try {
        const result = await router[mutationName].mutate(payload);
        if (!result?.success) {
          log.error(result?.message || `Failed to create ${category} memory`);
          process.exit(1);
          return;
        }

        if (options.json !== undefined) {
          outputJsonFields(result, options.json);
          return;
        }

        const memoryId = result.memoryId || 'unknown';
        const layerId = result[CATEGORY_ID_KEYS[category]] || 'unknown';
        console.log(
          `${pc.green('✓')} Created ${category} memory ${pc.bold(memoryId)} (${category}: ${pc.bold(layerId)})`,
        );
      } catch (error: any) {
        log.error(`Failed to create ${category}: ${error.message}`);
        process.exit(1);
        return;
      }
    });

  // ── edit ──────────────────────────────────────────────

  memory
    .command('edit <category> <id>')
    .description(`Update a memory entry (${CATEGORIES.join(', ')})`)
    .option('-t, --title <title>', 'Memory title')
    .option('--summary <summary>', 'Concise memory summary')
    .option('--details <details>', 'Detailed notes')
    .option('--memory-category <cat>', 'Memory domain category (e.g. work, personal)')
    .option('--type <type>', 'Entry type')
    .option('--role <role>', 'Role (for identity)')
    .option('--relationship <rel>', 'Relationship (for identity)')
    .option('-d, --description <desc>', 'Description (for identity/context)')
    .option('--episodic-date <date>', 'Episodic date in ISO format (for identity)')
    .option('--confidence <score>', 'Confidence score 0-1 (for identity)')
    .option(
      '--merge-strategy <strategy>',
      'Merge strategy for identity: merge, replace (default: merge)',
    )
    .option('--narrative <text>', 'Narrative (for activity)')
    .option('--notes <text>', 'Notes (for activity)')
    .option('--feedback <text>', 'Feedback (for activity)')
    .option('--status <status>', 'Status (for activity/context)')
    .option('--starts-at <date>', 'Start time in ISO format (for activity)')
    .option('--ends-at <date>', 'End time in ISO format (for activity)')
    .option('--timezone <tz>', 'IANA timezone (for activity)')
    .option('--impact <score>', 'Impact score 0-1 (for context)')
    .option('--urgency <score>', 'Urgency score 0-1 (for context)')
    .option('--directives <text>', 'Conclusion directives (for preference)')
    .option('--suggestions <suggestions...>', 'Follow-up suggestions (for preference)')
    .option('--priority <score>', 'Priority score 0-1 (for preference)')
    .option('--tags <tags...>', 'Tags')
    .option('--labels <labels...>', 'Extracted labels')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (category: string, id: string, options: Record<string, any>) => {
      if (!assertValidCategory(category)) return;

      let payload: Record<string, any>;
      try {
        payload = buildUpdatePayload(category, id, options);
      } catch (error: any) {
        log.error(error.message);
        process.exit(1);
        return;
      }

      const client = await getTrpcClient();
      const router = client.userMemories as any;
      const mutationName = `toolUpdate${capitalize(category)}Memory`;

      try {
        const result = await router[mutationName].mutate(payload);
        if (!result?.success) {
          log.error(result?.message || `Failed to update ${category} memory`);
          process.exit(1);
          return;
        }

        if (options.json !== undefined) {
          outputJsonFields(result, options.json);
          return;
        }

        console.log(`${pc.green('✓')} Updated ${category} memory ${pc.bold(id)}`);
      } catch (error: any) {
        log.error(`Failed to update ${category}: ${error.message}`);
        process.exit(1);
        return;
      }
    });

  // ── delete ────────────────────────────────────────────

  memory
    .command('delete <category> <id>')
    .description(`Delete a memory entry (${CATEGORIES.join(', ')})`)
    .option('-y, --yes', 'Skip confirmation prompt')
    .option('--reason <reason>', 'Reason for deleting this memory')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      async (
        category: string,
        id: string,
        options: { json?: string | boolean; reason?: string; yes?: boolean },
      ) => {
        if (!assertValidCategory(category)) return;

        if (!options.yes) {
          const confirmed = await confirm(`Delete this ${category} memory?`);
          if (!confirmed) {
            console.log('Cancelled.');
            return;
          }
        }

        const client = await getTrpcClient();
        const router = client.userMemories as any;
        const mutationName = `toolRemove${capitalize(category)}Memory`;

        try {
          const result = await router[mutationName].mutate({
            id,
            reason: options.reason || 'Deleted via CLI',
          });
          if (!result?.success) {
            log.error(result?.message || `Failed to delete ${category} memory`);
            process.exit(1);
            return;
          }

          if (options.json !== undefined) {
            outputJsonFields(result, options.json);
            return;
          }

          console.log(`${pc.green('✓')} Deleted ${category} memory ${pc.bold(id)}`);
        } catch (error: any) {
          log.error(`Failed to delete ${category}: ${error.message}`);
          process.exit(1);
          return;
        }
      },
    );

  // ── persona ───────────────────────────────────────────

  const persona = memory
    .command('persona')
    .enablePositionalOptions()
    .description('View or manage your memory persona summary')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { json?: string | boolean }) => {
      const client = await getTrpcClient();
      const result = await client.userMemory.getPersona.query();

      if (options.json !== undefined) {
        outputJsonFields(result, options.json);
        return;
      }

      if (!result) {
        console.log('No persona data available.');
        return;
      }

      console.log(pc.bold('User Persona'));
      console.log();
      console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
    });

  persona
    .command('edit')
    .description('Update your user persona content or summary')
    .option('-b, --body <content>', 'New persona content')
    .option('-F, --body-file <path>', 'Read new persona content from file')
    .option('-s, --summary <summary>', 'New persona summary/tagline')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      async (
        options: {
          body?: string;
          bodyFile?: string;
          json?: string | boolean;
          summary?: string;
        },
        cmd: Command,
      ) => {
        const jsonOption = options.json ?? cmd.parent?.opts<{ json?: string | boolean }>().json;

        if (options.body !== undefined && options.bodyFile !== undefined) {
          log.error('Cannot specify both --body and --body-file.');
          process.exit(1);
          return;
        }

        let content: string | undefined = options.body;
        if (options.bodyFile !== undefined) {
          if (!fs.existsSync(options.bodyFile)) {
            log.error(`File not found: ${options.bodyFile}`);
            process.exit(1);
            return;
          }
          content = fs.readFileSync(options.bodyFile, 'utf8');
        }

        if (content === undefined && options.summary === undefined) {
          log.error('No changes specified. Use --body, --body-file, or --summary.');
          process.exit(1);
          return;
        }

        const client = await getTrpcClient();
        const input: { content?: string; operationId?: string; summary?: string } = {};
        if (content !== undefined) input.content = content;
        if (options.summary !== undefined) input.summary = options.summary;
        if (process.env.LOBEHUB_OPERATION_ID) input.operationId = process.env.LOBEHUB_OPERATION_ID;

        try {
          const result = await client.userMemory.updatePersona.mutate(input);

          if (jsonOption !== undefined) {
            outputJsonFields(result, jsonOption);
            return;
          }

          const versionLabel =
            result?.version !== undefined ? ` (version: ${pc.bold(String(result.version))})` : '';
          console.log(`${pc.green('✓')} Updated user persona${versionLabel}`);
        } catch (error: any) {
          log.error(`Failed to update user persona: ${error.message}`);
          process.exit(1);
          return;
        }
      },
    );

  persona
    .command('delete')
    .description('Delete your user persona without removing memory entries')
    .option('-y, --yes', 'Skip confirmation prompt')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { json?: string | boolean; yes?: boolean }, cmd: Command) => {
      const jsonOption = options.json ?? cmd.parent?.opts<{ json?: string | boolean }>().json;

      if (!options.yes) {
        const confirmed = await confirm('Delete your user persona?');
        if (!confirmed) {
          console.log('Cancelled.');
          return;
        }
      }

      const client = await getTrpcClient();
      try {
        const result = await client.userMemory.deletePersona.mutate();

        if (jsonOption !== undefined) {
          outputJsonFields(result, jsonOption);
          return;
        }

        console.log(`${pc.green('✓')} Deleted user persona`);
      } catch (error: any) {
        log.error(`Failed to delete user persona: ${error.message}`);
        process.exit(1);
        return;
      }
    });

  persona
    .command('versions')
    .description('List persona version history')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { json?: string | boolean }, cmd: Command) => {
      const jsonOption = options.json ?? cmd.parent?.opts<{ json?: string | boolean }>().json;
      const client = await getTrpcClient();
      const versions = await client.userMemory.listPersonaVersions.query();

      if (jsonOption !== undefined) {
        outputJsonFields(versions, jsonOption);
        return;
      }

      if (!Array.isArray(versions) || versions.length === 0) {
        console.log('No persona versions found.');
        return;
      }

      const rows = versions.map((v: any) => [
        v.id || '',
        v.nextVersion !== null && v.nextVersion !== undefined ? `v${v.nextVersion}` : '-',
        v.saveSource || '-',
        v.createdAt ? formatTimestamp(v.createdAt) : '-',
        truncate(v.snapshotTagline || v.snapshotPersona || '', 50),
      ]);

      printTable(rows, ['ID', 'VERSION', 'SOURCE', 'CREATED', 'SUMMARY']);
    });

  persona
    .command('restore <historyId>')
    .description('Restore a previous persona version by history ID')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (historyId: string, options: { json?: string | boolean }, cmd: Command) => {
      const jsonOption = options.json ?? cmd.parent?.opts<{ json?: string | boolean }>().json;
      const client = await getTrpcClient();

      try {
        const result = await client.userMemory.restorePersonaVersion.mutate({ historyId });

        if (jsonOption !== undefined) {
          outputJsonFields(result, jsonOption);
          return;
        }

        const versionLabel =
          result?.personaVersion !== undefined
            ? ` (version: ${pc.bold(String(result.personaVersion))})`
            : '';
        console.log(
          `${pc.green('✓')} Restored persona version ${pc.bold(historyId)}${versionLabel}`,
        );
      } catch (error: any) {
        log.error(`Failed to restore persona version: ${error.message}`);
        process.exit(1);
        return;
      }
    });

  // ── extract ───────────────────────────────────────────

  memory
    .command('extract')
    .description('Extract memories from chat history')
    .option('--from <date>', 'Start date (ISO format)')
    .option('--to <date>', 'End date (ISO format)')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { from?: string; json?: string | boolean; to?: string }) => {
      const client = await getTrpcClient();

      const input: { fromDate?: Date; toDate?: Date } = {};
      if (options.from) input.fromDate = new Date(options.from);
      if (options.to) input.toDate = new Date(options.to);

      const result = await client.userMemory.requestMemoryFromChatTopic.mutate(input);

      if (options.json !== undefined) {
        outputJsonFields(result, options.json);
        return;
      }

      console.log(`${pc.green('✓')} Memory extraction started`);
      if ((result as any)?.id) {
        console.log(`Task ID: ${pc.bold((result as any).id)}`);
      }
      console.log(pc.dim('Use "lh memory extract-status" to check progress.'));
    });

  // ── extract-status ────────────────────────────────────

  memory
    .command('extract-status')
    .description('Check memory extraction task status')
    .option('--task-id <id>', 'Specific task ID to check')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { json?: string | boolean; taskId?: string }) => {
      const client = await getTrpcClient();

      const input: { taskId?: string } = {};
      if (options.taskId) input.taskId = options.taskId;

      const result = await client.userMemory.getMemoryExtractionTask.query(input);

      if (options.json !== undefined) {
        outputJsonFields(result, options.json);
        return;
      }

      if (!result) {
        console.log('No extraction task found.');
        return;
      }

      const r = result as any;
      console.log(pc.bold('Memory Extraction Task'));
      if (r.id) console.log(`  ID:     ${r.id}`);
      if (r.status) console.log(`  Status: ${r.status}`);
      if (r.metadata) console.log(`  Detail: ${JSON.stringify(r.metadata)}`);
    });
}

// ── Helpers ─────────────────────────────────────────────────

async function fetchCategory(client: any, category: Category): Promise<any[]> {
  const router = client.userMemory;
  switch (category) {
    case 'identity': {
      return router.getIdentities.query();
    }
    case 'activity': {
      return router.getActivities.query();
    }
    case 'context': {
      return router.getContexts.query();
    }
    case 'preference': {
      return router.getPreferences.query();
    }
    default: {
      return [];
    }
  }
}

function buildCreatePayload(category: Category, options: Record<string, any>): Record<string, any> {
  const tags: string[] = options.tags ?? options.labels ?? [];
  const labels: string[] = options.labels ?? options.tags ?? [];
  const memoryCategory: string = options.memoryCategory || 'personal';

  switch (category) {
    case 'identity': {
      const primary = options.description || options.summary || options.title || options.role;
      if (!primary) {
        throw new Error(
          'Missing required content for identity memory. Provide --description, --title, --summary, or --role.',
        );
      }

      const identityType: IdentityType =
        parseEnumOption(options.type, IDENTITY_TYPES, '--type') ?? 'personal';
      const relationship: Relationship =
        parseEnumOption(options.relationship, RELATIONSHIPS, '--relationship') ?? 'self';
      const scoreConfidence = parseScoreOption(options.confidence, '--confidence') ?? 1;
      const summary: string = options.summary || primary;
      const title: string = options.title || truncate(summary, 80);
      const description: string =
        options.description || options.summary || options.title || options.role;

      return {
        details: options.details ?? null,
        memoryCategory,
        memoryType: 'fact',
        summary,
        tags,
        title,
        withIdentity: {
          description,
          episodicDate: options.episodicDate ?? null,
          extractedLabels: labels,
          relationship,
          role: options.role ?? null,
          scoreConfidence,
          sourceEvidence: null,
          sourceIds: [],
          type: identityType,
        },
      };
    }

    case 'activity': {
      const narrative: string | undefined =
        options.narrative || options.description || options.summary || options.title;
      if (!narrative) {
        throw new Error(
          'Missing required content for activity memory. Provide --narrative, --description, --title, or --summary.',
        );
      }

      const summary: string = options.summary || narrative;
      const title: string = options.title || truncate(summary, 80);

      return {
        details: options.details ?? '',
        memoryCategory,
        memoryType: 'activity',
        summary,
        tags,
        title,
        withActivity: {
          endsAt: options.endsAt ?? null,
          feedback: options.feedback ?? null,
          narrative,
          notes: options.notes ?? null,
          startsAt: options.startsAt ?? null,
          status: options.status ?? 'pending',
          tags,
          timezone: options.timezone ?? null,
          type: options.type ?? 'other',
        },
      };
    }

    case 'context': {
      const description: string | undefined =
        options.description || options.summary || options.title;
      if (!description) {
        throw new Error(
          'Missing required content for context memory. Provide --title, --description, or --summary.',
        );
      }

      const currentStatus: ContextStatus =
        parseEnumOption(options.status, CONTEXT_STATUSES, '--status') ?? 'ongoing';
      const scoreImpact = parseScoreOption(options.impact, '--impact') ?? 0.5;
      const scoreUrgency = parseScoreOption(options.urgency, '--urgency') ?? 0.5;
      const summary: string = options.summary || description;
      const title: string = options.title || truncate(summary, 80);

      return {
        details: options.details ?? '',
        memoryCategory,
        memoryType: 'context',
        summary,
        tags,
        title,
        withContext: {
          associatedObjects: [],
          associatedSubjects: [],
          currentStatus,
          description,
          labels,
          scoreImpact,
          scoreUrgency,
          title,
          type: options.type ?? 'other',
        },
      };
    }

    case 'preference': {
      const directives: string | undefined =
        options.directives || options.description || options.summary || options.title;
      if (!directives) {
        throw new Error(
          'Missing required content for preference memory. Provide --directives, --description, --title, or --summary.',
        );
      }

      const scorePriority = parseScoreOption(options.priority, '--priority') ?? 0.5;
      const summary: string = options.summary || directives;
      const title: string = options.title || truncate(summary, 80);
      const suggestions: string[] = Array.isArray(options.suggestions) ? options.suggestions : [];

      return {
        details: options.details ?? '',
        memoryCategory,
        memoryType: 'preference',
        summary,
        tags,
        title,
        withPreference: {
          appContext: null,
          conclusionDirectives: directives,
          extractedLabels: labels,
          extractedScopes: [],
          originContext: null,
          scorePriority,
          suggestions,
          type: options.type ?? 'other',
        },
      };
    }
  }
}

function buildUpdatePayload(
  category: Category,
  id: string,
  options: Record<string, any>,
): Record<string, any> {
  const baseSet: Record<string, any> = {};
  if (options.title !== undefined) baseSet.title = options.title;
  if (options.summary !== undefined) baseSet.summary = options.summary;
  if (options.details !== undefined) baseSet.details = options.details;
  if (options.memoryCategory !== undefined) baseSet.memoryCategory = options.memoryCategory;
  if (options.tags !== undefined) {
    baseSet.tags = options.tags;
  } else if (options.labels !== undefined) {
    baseSet.tags = options.labels;
  }

  switch (category) {
    case 'identity': {
      const mergeStrategy: MergeStrategy =
        parseEnumOption(options.mergeStrategy, MERGE_STRATEGIES, '--merge-strategy') ?? 'merge';
      const withIdentity: Record<string, any> = {};

      const identityType = parseEnumOption(options.type, IDENTITY_TYPES, '--type');
      if (identityType !== undefined) withIdentity.type = identityType;

      const relationship = parseEnumOption(options.relationship, RELATIONSHIPS, '--relationship');
      if (relationship !== undefined) withIdentity.relationship = relationship;

      const scoreConfidence = parseScoreOption(options.confidence, '--confidence');
      if (scoreConfidence !== undefined) withIdentity.scoreConfidence = scoreConfidence;

      if (options.role !== undefined) withIdentity.role = options.role;
      if (options.description !== undefined) withIdentity.description = options.description;
      if (options.episodicDate !== undefined) withIdentity.episodicDate = options.episodicDate;
      if (options.labels !== undefined) withIdentity.extractedLabels = options.labels;

      if (Object.keys(baseSet).length === 0 && Object.keys(withIdentity).length === 0) {
        throw new Error('No changes specified. Provide at least one field to update.');
      }

      return {
        id,
        mergeStrategy,
        set: {
          ...baseSet,
          withIdentity,
        },
      };
    }

    case 'activity': {
      const withActivity: Record<string, any> = {};
      if (options.narrative !== undefined) withActivity.narrative = options.narrative;
      if (options.notes !== undefined) withActivity.notes = options.notes;
      if (options.feedback !== undefined) withActivity.feedback = options.feedback;
      if (options.status !== undefined) withActivity.status = options.status;
      if (options.type !== undefined) withActivity.type = options.type;
      if (options.startsAt !== undefined) withActivity.startsAt = options.startsAt;
      if (options.endsAt !== undefined) withActivity.endsAt = options.endsAt;
      if (options.timezone !== undefined) withActivity.timezone = options.timezone;
      if (options.tags !== undefined) {
        withActivity.tags = options.tags;
      } else if (options.labels !== undefined) {
        withActivity.tags = options.labels;
      }

      if (Object.keys(baseSet).length === 0 && Object.keys(withActivity).length === 0) {
        throw new Error('No changes specified. Provide at least one field to update.');
      }

      return {
        id,
        set: {
          ...baseSet,
          withActivity,
        },
      };
    }

    case 'context': {
      const withContext: Record<string, any> = {};
      if (options.title !== undefined) withContext.title = options.title;
      if (options.description !== undefined) withContext.description = options.description;

      const currentStatus = parseEnumOption(options.status, CONTEXT_STATUSES, '--status');
      if (currentStatus !== undefined) withContext.currentStatus = currentStatus;

      if (options.type !== undefined) withContext.type = options.type;

      const scoreImpact = parseScoreOption(options.impact, '--impact');
      if (scoreImpact !== undefined) withContext.scoreImpact = scoreImpact;

      const scoreUrgency = parseScoreOption(options.urgency, '--urgency');
      if (scoreUrgency !== undefined) withContext.scoreUrgency = scoreUrgency;

      if (Object.keys(baseSet).length === 0 && Object.keys(withContext).length === 0) {
        throw new Error('No changes specified. Provide at least one field to update.');
      }

      return {
        id,
        set: {
          ...baseSet,
          withContext,
        },
      };
    }

    case 'preference': {
      const withPreference: Record<string, any> = {};
      if (options.directives !== undefined)
        withPreference.conclusionDirectives = options.directives;
      if (options.suggestions !== undefined) withPreference.suggestions = options.suggestions;

      const scorePriority = parseScoreOption(options.priority, '--priority');
      if (scorePriority !== undefined) withPreference.scorePriority = scorePriority;

      if (Object.keys(baseSet).length === 0 && Object.keys(withPreference).length === 0) {
        throw new Error('No changes specified. Provide at least one field to update.');
      }

      return {
        id,
        set: {
          ...baseSet,
          withPreference,
        },
      };
    }
  }
}
