import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';

import { registerCommandWithAliases, registerGroupWithHiddenAliases } from './commandAlias';

const visibleNames = (cmd: Command) =>
  cmd
    .createHelp()
    .visibleCommands(cmd)
    .map((c) => c.name())
    .filter((name) => name !== 'help');

describe('commandAlias', () => {
  it('registers canonical visible command and cross-depth hidden legacy aliases sharing one handler', async () => {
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

    expect(visibleNames(kb)).toEqual(['file']);
    expect(visibleNames(file)).toEqual(['add']);

    await program.parseAsync(['kb', 'file', 'add', 'kb_1', '--ids', 'f1', 'f2'], { from: 'user' });
    expect(action).toHaveBeenLastCalledWith('kb_1', { ids: ['f1', 'f2'] });

    await program.parseAsync(['kb', 'add-files', 'kb_2', '--ids', 'f3'], { from: 'user' });
    expect(action).toHaveBeenLastCalledWith('kb_2', { ids: ['f3'] });
  });

  it('supports multiple same-parent aliases, .argument() inside configure, and exitOverride inheritance', async () => {
    const action = vi.fn();
    const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
    const goal = program.command('goal');

    registerCommandWithAliases(
      goal,
      'view',
      (cmd) =>
        cmd
          .argument('<id>', 'Goal ID')
          .option('--json', 'JSON output')
          .action((id: string, opts: { json?: boolean }) => action(id, opts)),
      [{ nameAndArgs: 'show' }, { nameAndArgs: 'graph' }],
    );

    expect(visibleNames(goal)).toEqual(['view']);

    await program.parseAsync(['goal', 'view', 'g_1', '--json'], { from: 'user' });
    expect(action).toHaveBeenLastCalledWith('g_1', { json: true });

    await program.parseAsync(['goal', 'show', 'g_2'], { from: 'user' });
    expect(action).toHaveBeenLastCalledWith('g_2', {});

    await program.parseAsync(['goal', 'graph', 'g_3'], { from: 'user' });
    expect(action).toHaveBeenLastCalledWith('g_3', {});

    // Inherited exitOverride throws instead of calling process.exit on missing required arg.
    await expect(program.parseAsync(['goal', 'show'], { from: 'user' })).rejects.toThrow();
  });

  it('registers nested canonical groups and hidden plural groups sharing children', async () => {
    const action = vi.fn();
    const program = new Command();
    const bot = program.command('bot');

    registerGroupWithHiddenAliases(
      bot,
      'messenger',
      'Manage messenger installations',
      (messenger) => {
        registerGroupWithHiddenAliases(
          messenger,
          'link',
          'Manage account links',
          (link) => {
            link.command('list').action(() => action('link-list'));
          },
          ['links'],
        );
      },
      ['messengers'],
    );

    expect(visibleNames(bot)).toEqual(['messenger']);
    const messengerCmd = bot.commands.find((c) => c.name() === 'messenger')!;
    expect(visibleNames(messengerCmd)).toEqual(['link']);

    for (const argv of [
      ['bot', 'messenger', 'link', 'list'],
      ['bot', 'messenger', 'links', 'list'],
      ['bot', 'messengers', 'link', 'list'],
      ['bot', 'messengers', 'links', 'list'],
    ]) {
      action.mockClear();
      await program.parseAsync(argv, { from: 'user' });
      expect(action).toHaveBeenCalledWith('link-list');
    }
  });
});
