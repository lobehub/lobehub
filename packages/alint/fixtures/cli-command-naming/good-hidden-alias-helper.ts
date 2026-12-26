import type { Command } from 'commander';

declare function registerCommandWithAliases(
  parent: Command,
  canonical: string,
  configure: (cmd: Command) => Command,
  hiddenAliases: ReadonlyArray<{ nameAndArgs: string; parent?: Command }>,
): Command;

export function registerSkillResourceGood(program: Command) {
  const skill = program.command('skill').description('Manage skills');
  const resource = skill.command('resource').description('Manage skill resources');

  registerCommandWithAliases(
    resource,
    'list <id>',
    (cmd) => cmd.description('List skill resources').action(() => {}),
    [{ nameAndArgs: 'resources <id>', parent: skill }],
  );

  registerCommandWithAliases(
    resource,
    'read <id> <path>',
    (cmd) => cmd.description('Read a skill resource').action(() => {}),
    [{ nameAndArgs: 'read-resource <id> <path>', parent: skill }],
  );
}
