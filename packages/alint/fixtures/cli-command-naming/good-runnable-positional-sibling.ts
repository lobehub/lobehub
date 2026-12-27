import type { Command } from 'commander';

export function registerDeviceGrantsGood(program: Command) {
  const device = program.command('device').description('Manage devices');

  // `grant` already takes positional args directly, so nesting `grant` into a group would break it.
  device
    .command('grant <deviceId> <userId>')
    .description('Grant access to a device')
    .action(() => {});

  device
    .command('revoke <deviceId> <userId>')
    .description('Revoke access to a device')
    .action(() => {});

  device
    .command('grants <deviceId>')
    .description('List active grants for a device')
    .action(() => {});
}
