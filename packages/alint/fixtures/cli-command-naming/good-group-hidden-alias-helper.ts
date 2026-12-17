import type { Command } from 'commander';

declare function registerGroupWithHiddenAliases(
  parent: Command,
  canonicalName: string,
  description: string,
  registerChildren: (group: Command) => void,
  hiddenNames: readonly string[],
): void;

export function registerArtboardFileGood(program: Command) {
  const artboard = program.command('artboard').description('Manage artboards');

  registerGroupWithHiddenAliases(
    artboard,
    'file',
    'Manage artboard files',
    (group) => {
      group.command('list <id>').action(() => {});
      group.command('read <id> <path>').action(() => {});
    },
    ['files'],
  );
}
