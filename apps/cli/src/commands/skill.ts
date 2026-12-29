import type { Command } from 'commander';
import pc from 'picocolors';

import type { TrpcClient } from '../api/client';
import { getTrpcClient } from '../api/client';
import { registerCommandWithAliases } from '../utils/commandAlias';
import { confirm, outputJson, printTable, truncate } from '../utils/format';
import { log } from '../utils/logger';
import { resolveUrlBuilder, resourcePath, withUrl, withUrls } from './resourceUrl';
import { registerSkillSyncCommands } from './skillSync';

type SourceType = 'github' | 'market' | 'url';

export function detectSourceType(source: string): SourceType {
  // GitHub URL: https://github.com/owner/repo
  if (source.startsWith('https://github.com/') || source.startsWith('http://github.com/')) {
    return 'github';
  }
  // GitHub shorthand: owner/repo (contains exactly one slash, no dots or colons)
  if (/^[\w-]+\/[\w.-]+$/.test(source)) {
    return 'github';
  }
  // Other URLs (ZIP, etc.)
  if (source.startsWith('https://') || source.startsWith('http://')) {
    return 'url';
  }
  // Marketplace identifier
  return 'market';
}

/** The skill's page: what a reply about the skill links to. */
const printSkillUrl = async (client: TrpcClient, id: string | undefined) => {
  const url = (await resolveUrlBuilder(client))(resourcePath.skill(id));
  if (url) console.log(`${pc.dim('URL:')} ${url}`);
};

export function registerSkillCommand(program: Command) {
  const skill = program.command('skill').alias('skills').description('Manage agent skills');

  // ── list ──────────────────────────────────────────────

  skill
    .command('list')
    .description('List skills')
    .option('--source <source>', 'Filter by source: builtin, market, user')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (options: { json?: string | boolean; source?: string }) => {
      if (options.source && !['builtin', 'market', 'user'].includes(options.source)) {
        log.error('Invalid source. Must be one of: builtin, market, user');
        process.exit(1);
        return;
      }

      const client = await getTrpcClient();

      const input: { source?: 'builtin' | 'market' | 'user' } = {};
      if (options.source) input.source = options.source as 'builtin' | 'market' | 'user';

      const result = await client.agentSkills.list.query(input);
      const items = result?.data ?? [];

      if (options.json !== undefined) {
        const fields = typeof options.json === 'string' ? options.json : undefined;
        const toUrl = await resolveUrlBuilder(client);
        outputJson(
          withUrls(items, toUrl, ({ id }) => resourcePath.skill(id)),
          fields,
        );
        return;
      }

      if (items.length === 0) {
        console.log('No skills found.');
        return;
      }

      const rows = items.map((s: any) => [
        s.id || '',
        truncate(s.name || '', 30),
        truncate(s.description || '', 40),
        s.source || '',
        s.identifier || '',
      ]);

      printTable(rows, ['ID', 'NAME', 'DESCRIPTION', 'SOURCE', 'IDENTIFIER']);
    });

  // ── view ──────────────────────────────────────────────

  skill
    .command('view <id>')
    .description('View skill details')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (id: string, options: { json?: string | boolean }) => {
      const client = await getTrpcClient();
      const result = await client.agentSkills.getById.query({ id });

      if (!result) {
        log.error(`Skill not found: ${id}`);
        process.exit(1);
        return;
      }

      if (options.json !== undefined) {
        const fields = typeof options.json === 'string' ? options.json : undefined;
        outputJson(
          withUrl(result, await resolveUrlBuilder(client), resourcePath.skill(result.id)),
          fields,
        );
        return;
      }

      const r = result as any;
      console.log(pc.bold(r.name || 'Untitled'));
      const meta: string[] = [];
      if (r.description) meta.push(r.description);
      if (r.source) meta.push(`Source: ${r.source}`);
      if (r.identifier) meta.push(`ID: ${r.identifier}`);
      if (meta.length > 0) console.log(pc.dim(meta.join(' · ')));
      await printSkillUrl(client, id);

      if (r.content) {
        console.log();
        console.log(pc.bold('Content:'));
        console.log(r.content);
      }
    });

  // ── create ────────────────────────────────────────────

  skill
    .command('create')
    .description('Create a user skill')
    .requiredOption('-n, --name <name>', 'Skill name')
    .requiredOption('-d, --description <desc>', 'Skill description')
    .requiredOption('-c, --content <content>', 'Skill content (prompt)')
    .option('-i, --identifier <id>', 'Custom identifier')
    .action(
      async (options: {
        content: string;
        description: string;
        identifier?: string;
        name: string;
      }) => {
        const client = await getTrpcClient();

        const input: {
          content: string;
          description: string;
          identifier?: string;
          name: string;
        } = {
          content: options.content,
          description: options.description,
          name: options.name,
        };
        if (options.identifier) input.identifier = options.identifier;

        const result = await client.agentSkills.create.mutate(input);
        console.log(`${pc.green('✓')} Created skill ${pc.bold(result?.id ?? options.name)}`);
        await printSkillUrl(client, result?.id);
      },
    );

  // ── edit ──────────────────────────────────────────────

  skill
    .command('edit <id>')
    .description('Update a skill')
    .option('-c, --content <content>', 'New content')
    .option('-n, --name <name>', 'New name (via manifest)')
    .option('-d, --description <desc>', 'New description (via manifest)')
    .action(
      async (id: string, options: { content?: string; description?: string; name?: string }) => {
        if (!options.content && !options.name && !options.description) {
          log.error('No changes specified. Use --content, --name, or --description.');
          process.exit(1);
          return;
        }

        const client = await getTrpcClient();

        const input: Record<string, any> = { id };
        if (options.content) input.content = options.content;

        if (options.name || options.description) {
          const manifest: Record<string, any> = {};
          if (options.name) manifest.name = options.name;
          if (options.description) manifest.description = options.description;
          input.manifest = manifest;
        }

        await client.agentSkills.update.mutate(input as any);
        console.log(`${pc.green('✓')} Updated skill ${pc.bold(id)}`);
        await printSkillUrl(client, id);
      },
    );

  // ── delete ────────────────────────────────────────────

  skill
    .command('delete <id>')
    .description('Delete a skill')
    .option('--yes', 'Skip confirmation prompt')
    .action(async (id: string, options: { yes?: boolean }) => {
      if (!options.yes) {
        const confirmed = await confirm('Are you sure you want to delete this skill?');
        if (!confirmed) {
          console.log('Cancelled.');
          return;
        }
      }

      const client = await getTrpcClient();
      const result = await client.agentSkills.delete.mutate({ id });
      if (!(result as { success?: boolean } | undefined)?.success) {
        log.error(`Skill not found: ${id}`);
        process.exit(1);
        return;
      }
      console.log(`${pc.green('✓')} Deleted skill ${pc.bold(id)}`);
    });

  // ── search ────────────────────────────────────────────

  skill
    .command('search <query>')
    .description('Search skills')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(async (query: string, options: { json?: string | boolean }) => {
      const client = await getTrpcClient();
      const result = await client.agentSkills.search.query({ query });
      const items = result?.data ?? [];

      if (options.json !== undefined) {
        const fields = typeof options.json === 'string' ? options.json : undefined;
        const toUrl = await resolveUrlBuilder(client);
        outputJson(
          withUrls(items, toUrl, ({ id }) => resourcePath.skill(id)),
          fields,
        );
        return;
      }

      if (items.length === 0) {
        console.log('No skills found.');
        return;
      }

      const rows = items.map((s: any) => [
        s.id || '',
        truncate(s.name || '', 30),
        truncate(s.description || '', 50),
      ]);

      printTable(rows, ['ID', 'NAME', 'DESCRIPTION']);
    });

  // ── install (alias: i) ───────────────────────────────────

  skill
    .command('install <source>')
    .alias('i')
    .description(
      'Install a skill (auto-detects: GitHub URL/shorthand, ZIP URL, or marketplace identifier)',
    )
    .option('--branch <branch>', 'Branch name (GitHub only)')
    .action(async (source: string, options: { branch?: string }) => {
      const client = await getTrpcClient();
      const sourceType = detectSourceType(source);

      if (sourceType === 'github') {
        const gitUrl = source.startsWith('https://') ? source : `https://github.com/${source}`;
        const input: { branch?: string; gitUrl: string } = { gitUrl };
        if (options.branch) input.branch = options.branch;

        const installed = (await client.agentSkills.importFromGitHub.mutate(input))?.skill;
        console.log(
          `${pc.green('✓')} Installed skill from GitHub ${pc.bold(installed?.name ?? '')}`,
        );
        await printSkillUrl(client, installed?.id);
      } else if (sourceType === 'url') {
        const installed = (await client.agentSkills.importFromUrl.mutate({ url: source }))?.skill;
        console.log(`${pc.green('✓')} Installed skill from URL ${pc.bold(installed?.name ?? '')}`);
        await printSkillUrl(client, installed?.id);
      } else {
        const installed = (await client.agentSkills.importFromMarket.mutate({ identifier: source }))
          ?.skill;
        console.log(`${pc.green('✓')} Installed skill ${pc.bold(source)}`);
        await printSkillUrl(client, installed?.id);
      }
    });

  registerSkillSyncCommands(skill);

  // ── resource ──────────────────────────────────────────

  const skillResource = skill.command('resource').description('Manage skill resource files');

  registerCommandWithAliases(
    skillResource,
    'list <id>',
    (cmd) =>
      cmd
        .description('List skill resource files')
        .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
        .action(async (id: string, options: { json?: string | boolean }) => {
          const client = await getTrpcClient();
          const result = await client.agentSkills.listResources.query({ id });
          const items = Array.isArray(result) ? result : [];

          if (options.json !== undefined) {
            const fields = typeof options.json === 'string' ? options.json : undefined;
            outputJson(items, fields);
            return;
          }

          if (items.length === 0) {
            console.log('No resources found.');
            return;
          }

          const rows = items.map((r: any) => [
            truncate(r.path || r.name || '', 60),
            r.type || '',
            r.size ? `${Math.round(r.size / 1024)}KB` : '',
          ]);

          printTable(rows, ['PATH', 'TYPE', 'SIZE']);
        }),
    [{ nameAndArgs: 'resources <id>', parent: skill }],
  );

  registerCommandWithAliases(
    skillResource,
    'read <id> <path>',
    (cmd) =>
      cmd.description('Read a skill resource file').action(async (id: string, path: string) => {
        const client = await getTrpcClient();
        const result = await client.agentSkills.readResource.query({ id, path });

        if (!result) {
          log.error(`Resource not found: ${path}`);
          process.exit(1);
          return;
        }

        const r = result as any;
        if (r.content) {
          process.stdout.write(r.content);
        } else {
          console.log(JSON.stringify(result, null, 2));
        }
      }),
    [{ nameAndArgs: 'read-resource <id> <path>', parent: skill }],
  );
}
