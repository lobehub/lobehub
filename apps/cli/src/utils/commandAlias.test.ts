import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';

import { registerCommandWithAliases, registerGroupWithHiddenAliases } from './commandAlias';

describe('commandAlias', () => {
  it('registers canonical visible command and hidden legacy aliases sharing one handler', async () => {
    const action = vi.fn();
    const program = new Command();
    const kb = program.command('kb');
    const file = kb.command('file');

    registerCommandWithAliases(
      file,
      'add <kbId>',
      (cmd) =>
        cmd
          .description('Add files')
          .requiredOption('--ids <ids...>', 'File IDs')
          .action((kbId: string, opts: { ids: string[] }) => action(kbId, opts)),
      [{ nameAndArgs: 'add-files <kbId>', parent: kb }],
    );

    const kbVisible = kb
      .createHelp()
      .visibleCommands(kb)
      .map((c) => c.name())
      .filter((name) => name !== 'help');
    expect(kbVisible).toEqual(['file']);

    const fileVisible = file
      .createHelp()
      .visibleCommands(file)
      .map((c) => c.name())
      .filter((name) => name !== 'help');
    expect(fileVisible).toEqual(['add']);

    await program.parseAsync(['kb', 'file', 'add', 'kb_1', '--ids', 'f1', 'f2'], { from: 'user' });
    expect(action).toHaveBeenLastCalledWith('kb_1', { ids: ['f1', 'f2'] });

    await program.parseAsync(['kb', 'add-files', 'kb_2', '--ids', 'f3'], { from: 'user' });
    expect(action).toHaveBeenLastCalledWith('kb_2', { ids: ['f3'] });
  });

  it('registers canonical group and hidden plural group sharing children', async () => {
    const action = vi.fn();
    const program = new Command();
    const artboard = program.command('artboard');

    registerGroupWithHiddenAliases(
      artboard,
      'file',
      'Manage artboard files',
      (group) => {
        group.command('list <id>').action((id: string) => action(id));
      },
      ['files'],
    );

    const visible = artboard
      .createHelp()
      .visibleCommands(artboard)
      .map((c) => c.name())
      .filter((name) => name !== 'help');
    expect(visible).toEqual(['file']);

    await program.parseAsync(['artboard', 'file', 'list', 'ab_1'], { from: 'user' });
    expect(action).toHaveBeenLastCalledWith('ab_1');

    await program.parseAsync(['artboard', 'files', 'list', 'ab_2'], { from: 'user' });
    expect(action).toHaveBeenLastCalledWith('ab_2');
  });
});
