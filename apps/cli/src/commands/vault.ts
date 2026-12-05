import { randomUUID } from 'node:crypto';

import type { Command } from 'commander';
import pc from 'picocolors';

import { getChannelApi } from '../api/channel';
import { outputJson } from '../utils/format';
import { log } from '../utils/logger';

export function registerVaultCommand(program: Command) {
  const vault = program.command('vault').description('Keys and tokens saved in your LobeHub vault');

  vault
    .command('request <name>')
    .description(
      'Inside a Channel run: post a card where the person saves a key or token for you, or allows one they saved. You never see it in the chat',
    )
    .option('--reason <text>', 'One short sentence on what you will do with it, shown on the card')
    .option('--request-key <key>', 'Reuse to retry without posting twice')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .addHelpText(
      'after',
      '\n<name> is the environment variable you need it in, for example GITHUB_TOKEN.',
    )
    .action(
      async (
        name: string,
        options: { json?: string | boolean; reason?: string; requestKey?: string },
      ) => {
        try {
          const channel = await getChannelApi();
          if (!channel.requestCredential)
            throw new Error('This server does not take credential requests');
          const result = await channel.requestCredential.mutate({
            key: name,
            reason: options.reason,
            requestKey: options.requestKey ?? randomUUID(),
          });
          if (options.json !== undefined) {
            outputJson(result, typeof options.json === 'string' ? options.json : undefined);
            return;
          }
          console.log(
            `${pc.green('✓')} Posted a card asking for ${pc.bold(result.key)}. It is usable from your next turn once allowed.`,
          );
        } catch (error) {
          log.error(error instanceof Error ? error.message : String(error));
          process.exit(1);
        }
      },
    );
}
