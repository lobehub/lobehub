import type { Command } from 'commander';

export function registerArtboardFilesBad(program: Command) {
  const artboard = program.command('artboard').description('Manage artboards');

  // alint-expect
  const files = artboard.command('files').description('Manage artboard files');

  files.command('list <id>').action(() => {});
  files.command('read <id> <path>').action(() => {});
}
