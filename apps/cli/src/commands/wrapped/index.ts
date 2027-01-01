import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Command } from 'commander';
import pc from 'picocolors';

import { outputJson } from '../../utils/format';
import { openUrlInBrowser, publishWrappedPayload } from './publish';
import { scanLocalAgents } from './scanner';
import { registerWrappedSkillSubcommand } from './skill';
import { type LocalWrappedUploadPayload, WRAPPED_DEFAULT_YEAR } from './types';

interface WrappedCommonOptions {
  anonymous?: boolean;
  handle?: string;
  json?: boolean;
  offline?: boolean;
  open?: boolean;
  out?: string;
  server?: string;
  stories?: boolean;
  tz?: string;
  year?: string;
}

const parseYearOption = (raw?: string): number => {
  if (!raw) return WRAPPED_DEFAULT_YEAR;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 2025 || parsed > 2027) {
    throw new Error(`Unsupported year "${raw}". Expected 2025, 2026, or 2027.`);
  }
  return parsed;
};

const printScanSummary = (payload: LocalWrappedUploadPayload) => {
  const sorted = [...payload.agents].sort((a, b) => b.sessions - a.sessions);
  const activeCount = sorted.filter((a) => a.sessions > 0).length;

  console.log(
    `\n${pc.bold(`Detected ${sorted.length} local AI agents`)} ${pc.dim(`(${activeCount} active in ${payload.year}, metadata-only scan)`)}`,
  );
  for (const agent of sorted.slice(0, 10)) {
    const statText =
      agent.sessions > 0
        ? `${agent.sessions.toLocaleString()} sessions · ${agent.activeDays}d active`
        : '0 sessions (installed / untouched)';
    console.log(`  ${pc.cyan('•')} ${pc.bold(agent.displayName)} ${pc.dim(`— ${statText}`)}`);
  }
  if (sorted.length > 10) {
    console.log(pc.dim(`  … and ${sorted.length - 10} more`));
  }
};

const runScanAndOptionallyPublish = async (
  options: WrappedCommonOptions,
  forceOffline: boolean,
) => {
  const year = parseYearOption(options.year);
  const payload = await scanLocalAgents({
    handle: options.handle,
    includeStories: options.stories !== false,
    timezone: options.tz,
    year,
  });

  if (options.out) {
    const targetPath = path.resolve(options.out);
    await writeFile(targetPath, JSON.stringify(payload, null, 2), 'utf8');
    if (!options.json) {
      console.log(`${pc.green('✓')} Saved metadata-only scan JSON to ${pc.dim(targetPath)}`);
    }
  }

  const offline = forceOffline || Boolean(options.offline);
  if (offline) {
    if (options.json) return outputJson(payload);
    printScanSummary(payload);
    if (!options.out) {
      console.log(
        pc.dim(
          '\nTip: run `lh wrapped` without --offline to get an interactive link, or add --out <file>.',
        ),
      );
    }
    return;
  }

  if (payload.agents.length === 0) {
    if (options.json) return outputJson({ agents: [], published: null, year });
    console.log(pc.yellow('No locally installed AI coding or desktop agents were detected.'));
    return;
  }

  const published = await publishWrappedPayload({
    anonymous: options.anonymous,
    payload,
    serverUrl: options.server,
  });

  if (options.open) {
    await openUrlInBrowser(published.url);
  }

  if (options.json) {
    return outputJson({
      agentCount: payload.agents.length,
      ...published,
    });
  }

  printScanSummary(payload);
  console.log('');
  console.log(
    `${pc.green('✓')} Interactive Wrapped ready: ${pc.bold(pc.underline(published.url))}`,
  );
  console.log(
    pc.dim(
      published.authenticated
        ? '  Signed in: linked to your LobeHub account for Cloud + Local merge.'
        : '  Guest mode (no login required). Sign in on the page anytime to merge with LobeHub Cloud agents.',
    ),
  );
};

export function registerWrappedCommand(program: Command) {
  const wrapped = program
    .command('wrapped')
    .description(
      'Scan local AI coding/desktop agents (metadata-only) and generate an annual Wrapped tier list',
    )
    .option('--year <year>', 'Calendar year to summarize', String(WRAPPED_DEFAULT_YEAR))
    .option('--tz <timezone>', 'IANA timezone for daily & late-night bucketing')
    .option('--handle <name>', 'Display handle shown on the Wrapped card (defaults to OS username)')
    .option('--out <file>', 'Also save the metadata-only scan JSON to a local file')
    .option('--offline', 'Scan locally without uploading a snapshot')
    .option('--anonymous', 'Publish without attaching local LobeHub credentials')
    .option('--server <url>', 'Override target LobeHub server URL')
    .option('--open', 'Open the generated Wrapped page in your default browser')
    .option('--no-stories', 'Skip per-agent timeline aggregates to keep upload minimal')
    .option('--json', 'Output machine-readable JSON')
    .action(async (options: WrappedCommonOptions) => {
      await runScanAndOptionallyPublish(options, false);
    });

  wrapped
    .command('scan')
    .description('Scan locally installed AI agents without uploading (metadata-only)')
    .option('--year <year>', 'Calendar year to summarize', String(WRAPPED_DEFAULT_YEAR))
    .option('--tz <timezone>', 'IANA timezone for daily & late-night bucketing')
    .option('--handle <name>', 'Display handle shown on the Wrapped card (defaults to OS username)')
    .option('--out <file>', 'Write scan JSON to a file')
    .option('--no-stories', 'Skip per-agent timeline aggregates')
    .option('--json', 'Output scan JSON to stdout')
    .action(async (options: WrappedCommonOptions) => {
      await runScanAndOptionallyPublish(options, true);
    });

  wrapped
    .command('publish')
    .description('Publish a previously scanned local Wrapped JSON file to get a web link')
    .requiredOption('--file <path>', 'Path to a scan JSON generated by `lh wrapped scan`')
    .option('--anonymous', 'Publish without attaching local LobeHub credentials')
    .option('--server <url>', 'Override target LobeHub server URL')
    .option('--open', 'Open the generated Wrapped page in your default browser')
    .option('--json', 'Output machine-readable JSON')
    .action(
      async (options: {
        anonymous?: boolean;
        file: string;
        json?: boolean;
        open?: boolean;
        server?: string;
      }) => {
        const raw = await readFile(path.resolve(options.file), 'utf8');
        const payload = JSON.parse(raw) as LocalWrappedUploadPayload;
        const published = await publishWrappedPayload({
          anonymous: options.anonymous,
          payload,
          serverUrl: options.server,
        });
        if (options.open) {
          await openUrlInBrowser(published.url);
        }
        if (options.json) return outputJson(published);
        console.log(`${pc.green('✓')} Published Wrapped: ${pc.bold(pc.underline(published.url))}`);
      },
    );

  registerWrappedSkillSubcommand(wrapped);
}
