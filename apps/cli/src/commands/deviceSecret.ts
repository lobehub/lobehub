import { randomUUID } from 'node:crypto';

import type { Command } from 'commander';
import pc from 'picocolors';

import { getChannelApi } from '../api/channel';
import { readSessionDevice } from '../device/sessionDevice';
import { outputJson } from '../utils/format';
import { log } from '../utils/logger';

const NOT_SUPPORTED = 'This server does not support one-time device secrets';

/** The device named with `--device`, else the one this conversation remembers. */
const resolveDevice = (deviceId: string | undefined) => {
  const resolved = deviceId ?? readSessionDevice()?.deviceId;
  if (!resolved)
    throw new Error(
      'No device for this conversation yet. Pass `--device <deviceId>` (ids from `lh device list`), or set one with `lh device use <deviceId>`.',
    );
  return resolved;
};

const fail = (error: unknown) => {
  log.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
};

/**
 * `lh device secret`: inside a Channel run, ask the person for a password one of their devices
 * types once, then type it by handle. A thin client of the server's channel procedures; the device
 * signs the request and the value never reaches the server, the chat or the Agent.
 */
export function registerDeviceSecretCommand(device: Command) {
  const secret = device
    .command('secret')
    .description(
      'Inside a Channel run: have the person send a password that a device types once into a terminal prompt or a password field. You only ever get a handle',
    );

  secret
    .command('ask')
    .description(
      'Post a card asking the person for a one-time password the device will type. Run it while the target is waiting: a terminal at its password prompt (`--terminal`, e.g. an `lh term` session), or focus on a password field (`--field`)',
    )
    .requiredOption('--label <text>', 'What is asked for, shown on the card, e.g. "sudo password"')
    .option(
      '--terminal <terminalId>',
      'The terminal sitting at the password prompt: the name of an `lh term` session on that device, or a device terminal id',
    )
    .option('--field', 'The password field that has focus on the device')
    .option('--reason <text>', 'One short sentence on why, shown on the card as your words')
    .option('--device <deviceId>', 'Defaults to the device this conversation remembers')
    .option('--request-key <key>', 'Reuse to retry without posting twice')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .addHelpText(
      'after',
      '\nFor a terminal prompt, start the command in `lh term` on the device and wait for the prompt first, then name the session:\n  lh term new --name sudo-test -- sudo -v\n  lh term wait sudo-test --for "[Pp]assword"\n  lh device secret ask --terminal sudo-test --label "sudo password"\n\nThe person answers on the card; you then get a message with a handle such as secret://…, usable once. Type it with `lh device secret type <handle> --terminal sudo-test`.',
    )
    .action(
      async (options: {
        device?: string;
        field?: boolean;
        json?: string | boolean;
        label: string;
        reason?: string;
        requestKey?: string;
        terminal?: string;
      }) => {
        try {
          if (!!options.field === !!options.terminal)
            throw new Error('Pass exactly one target: `--terminal <terminalId>` or `--field`');
          const channel = await getChannelApi();
          if (!channel.requestDeviceSecret) throw new Error(NOT_SUPPORTED);
          const result = await channel.requestDeviceSecret.mutate({
            deviceId: resolveDevice(options.device),
            label: options.label,
            reason: options.reason,
            requestKey: options.requestKey ?? randomUUID(),
            target: options.field ? 'secure-field' : 'terminal',
            terminalId: options.terminal,
          });
          if (options.json !== undefined) {
            outputJson(result, typeof options.json === 'string' ? options.json : undefined);
            return;
          }
          console.log(
            `${pc.green('✓')} Posted a card asking for ${pc.bold(options.label)}. Once the person answers, a message brings you the handle; keep the target waiting until then.`,
          );
        } catch (error) {
          fail(error);
        }
      },
    );

  secret
    .command('type <handle>')
    .description(
      'Have the device type a secret it holds into the target its request named. Works once, and only for the run that asked',
    )
    .option(
      '--terminal <terminalId>',
      'The terminal at the password prompt, as named when asking: an `lh term` session name or a device terminal id',
    )
    .option('--device <deviceId>', 'Defaults to the device this conversation remembers')
    .option('--json [fields]', 'Output JSON, optionally specify fields (comma-separated)')
    .action(
      async (
        handle: string,
        options: { device?: string; json?: string | boolean; terminal?: string },
      ) => {
        try {
          const channel = await getChannelApi();
          if (!channel.typeDeviceSecret) throw new Error(NOT_SUPPORTED);
          const result = await channel.typeDeviceSecret.mutate({
            deviceId: resolveDevice(options.device),
            handle,
            terminalId: options.terminal,
          });
          if (options.json !== undefined) {
            outputJson(result, typeof options.json === 'string' ? options.json : undefined);
            if (!result.ok) process.exitCode = 1;
            return;
          }
          if (!result.ok) throw new Error(result.message);
          console.log(`${pc.green('✓')} ${result.message}`);
        } catch (error) {
          fail(error);
        }
      },
    );
}
