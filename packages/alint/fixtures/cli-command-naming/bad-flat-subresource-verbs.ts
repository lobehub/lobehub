import type { Command } from 'commander';

export function registerKbFilesBad(program: Command) {
  const kb = program.command('kb').description('Manage knowledge bases');

  // alint-expect
  kb.command('add-files <kbId>')
    .description('Add files to a knowledge base')
    .action(() => {});

  kb.command('remove-files <kbId>')
    .description('Remove files from a knowledge base')
    .action(() => {});
}
