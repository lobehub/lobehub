import type { Command } from 'commander';

export function registerKbFilesGood(program: Command) {
  const kb = program.command('kb').description('Manage knowledge bases');
  const file = kb.command('file').description('Manage knowledge base files');

  const configureAdd = (cmd: Command) =>
    cmd.description('Add files to a knowledge base').action(() => {});
  const configureRemove = (cmd: Command) =>
    cmd.description('Remove files from a knowledge base').action(() => {});

  configureAdd(file.command('add <kbId>'));
  configureRemove(file.command('remove <kbId>'));

  // Hidden backward-compatible aliases for legacy flat spellings.
  configureAdd(kb.command('add-files <kbId>', { hidden: true }));
  configureRemove(kb.command('remove-files <kbId>', { hidden: true }));
}
