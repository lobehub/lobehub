import type { Command } from 'commander';

export function registerSingleCompoundGood(program: Command) {
  const webhook = program.command('webhook').description('Manage webhooks');

  webhook.command('list').action(() => {});
  webhook
    .command('rotate-key <id>')
    .description('Rotate signing secret')
    .action(() => {});
  webhook
    .command('test <id>')
    .description('Send a test event')
    .action(() => {});

  program
    .command('tool-worker', { hidden: true })
    .description('Internal worker')
    .action(() => {});
}
