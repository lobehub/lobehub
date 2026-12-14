import type { Command } from 'commander';
import pc from 'picocolors';

import { getChannelApi } from '../api/channel';
import { outputJson } from '../utils/format';
import { log } from '../utils/logger';
import { defaultRequestKey } from '../utils/requestKey';

export function registerVaultCommand(program: Command) {
  const vault = program.command('vault').description('Keys and tokens saved in your LobeHub vault');

  vault
    .command('request <names...>')
    .description(
      'Inside a Channel run: post a card where the person saves keys or tokens for you, or allows ones they saved. You never see them in the chat',
    )
    .option('--reason <text>', 'One short sentence on what you will do with it, shown on the card')
    .option(
      '--request-key <key>',
      'Defaults to one derived from this run and what you send, so repeating the same command in a run posts once',
    )
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .addHelpText(
      'after',
      '\n<names> are the environment variables you need, for example GITHUB_TOKEN. Name every credential the task needs together to put them on one card: lh vault request S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY\n\nFor a one-time password a device types into a terminal prompt (sudo, ssh) or a password field, use `lh device secret ask` instead: nothing is saved and you never see it.',
    )
    .action(
      async (
        names: string[],
        options: { json?: string | boolean; reason?: string; requestKey?: string },
      ) => {
        try {
          const channel = await getChannelApi();
          if (!channel.requestCredential)
            throw new Error('This server does not take credential requests');
          const keys = [...new Set(names)];
          const result = await channel.requestCredential.mutate({
            // Servers from before several keys per card take only `key`, so one name goes alone.
            key: keys[0],
            ...(keys.length > 1 && { keys }),
            reason: options.reason,
            requestKey:
              options.requestKey ??
              defaultRequestKey('vault.request', { keys, reason: options.reason }),
          });
          if (options.json !== undefined) {
            outputJson(result, typeof options.json === 'string' ? options.json : undefined);
            return;
          }
          console.log(
            `${pc.green('✓')} Posted a card asking for ${pc.bold((result.keys ?? [result.key]).join(', '))}. ${(result.keys?.length ?? 1) > 1 ? 'They are' : 'It is'} usable from your next turn once allowed.`,
          );
        } catch (error) {
          log.error(error instanceof Error ? error.message : String(error));
          process.exit(1);
        }
      },
    );
}
