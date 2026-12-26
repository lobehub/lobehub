import type { Command } from 'commander';
import pc from 'picocolors';

import { getChannelApi } from '../api/channel';
import { getTrpcClient } from '../api/client';
import { outputJson } from '../utils/format';
import { log } from '../utils/logger';
import { defaultRequestKey } from '../utils/requestKey';

/** The capabilities of the run's operation token (`LOBEHUB_JWT`), or none outside a run. */
const operationCapabilities = (): string[] => {
  const jwt = process.env.LOBEHUB_JWT;
  if (!jwt) return [];
  try {
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
    return claims?.purpose === 'hetero-operation' && Array.isArray(claims.capabilities)
      ? claims.capabilities.filter((item: unknown): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
};

interface RequestResult {
  key: string;
  keys?: string[];
}

type VaultRequestInput = {
  key: string;
  keys?: string[];
  reason?: string;
  requestKey: string;
};

/**
 * A run in the person's own conversation posts the card there (`vault.requestCredential`, its
 * token's `vault:request`); a Channel run, or a login naming one, posts the Channel's card.
 */
const postRequest = async (input: VaultRequestInput): Promise<RequestResult> => {
  if (operationCapabilities().includes('vault:request')) {
    const client = (await getTrpcClient()) as unknown as {
      vault: { requestCredential: { mutate: (input: unknown) => Promise<RequestResult> } };
    };
    const messageId = process.env.LOBEHUB_ASSISTANT_MESSAGE_ID?.trim();
    return client.vault.requestCredential.mutate({
      ...input,
      ...(messageId && { messageId }),
    });
  }
  const channel = await getChannelApi();
  if (!channel.requestCredential) throw new Error('This server does not take credential requests');
  return channel.requestCredential.mutate(input);
};

export function registerVaultCommand(program: Command) {
  const vault = program.command('vault').description('Keys and tokens saved in your LobeHub vault');

  vault
    .command('request <names...>')
    .description(
      'Inside a LobeHub run: post a card in this conversation where the person saves keys or tokens for you, or allows ones they saved. You never see them in the chat',
    )
    .option('--reason <text>', 'One short sentence on what you will do with it, shown on the card')
    .option(
      '--request-key <key>',
      'Defaults to one derived from this run and what you send, so repeating the same command in a run posts once',
    )
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .addHelpText(
      'after',
      '\n<names> are the environment variables you need, for example GITHUB_TOKEN. Name every credential the task needs together to put them on one card: lh vault request S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY\n\nThe run that asks never gets them: once the person allows them, they are in the environment of your next run in this conversation. End your turn saying the card is there.\n\nFor a one-time password a device types into a terminal prompt (sudo, ssh) or a password field, use `lh device secret ask` instead: nothing is saved and you never see it.',
    )
    .action(
      async (
        names: string[],
        options: { json?: string | boolean; reason?: string; requestKey?: string },
      ) => {
        try {
          const keys = [...new Set(names)];
          const result = await postRequest({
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
          const posted = result.keys ?? [result.key];
          console.log(
            `${pc.green('✓')} Posted a card asking for ${pc.bold(posted.join(', '))}. This run cannot read ${posted.length > 1 ? 'them' : 'it'}: once the person allows ${posted.length > 1 ? 'them' : 'it'}, ${posted.length > 1 ? 'they are' : 'it is'} in your environment from your next run in this conversation. End your turn saying the card is there.`,
          );
        } catch (error) {
          log.error(error instanceof Error ? error.message : String(error));
          process.exit(1);
        }
      },
    );
}
