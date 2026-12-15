import type { Command } from 'commander';

export interface HiddenCommandAlias {
  /** Command spec on `parent`, e.g. `'add-files <knowledgeBaseId>'`. */
  nameAndArgs: string;
  /** Parent command to attach the hidden alias to. Defaults to the canonical command's parent. */
  parent?: Command;
}

export type CommandConfigurator = (command: Command) => Command;

/**
 * Register a canonical visible Commander subcommand and any number of hidden
 * backward-compatible legacy aliases sharing the exact same options and action.
 *
 * Uses `parent.command(nameAndArgs, { hidden: true })` so Commander copies
 * inherited settings (`exitOverride`, `configureOutput`) onto each alias while
 * keeping legacy spellings out of `--help`, `lh man`, generated roff pages, and
 * shell completions.
 */
export function registerCommandWithAliases(
  parent: Command,
  canonicalNameAndArgs: string,
  configure: CommandConfigurator,
  hiddenAliases: readonly HiddenCommandAlias[],
): Command {
  const canonical = configure(parent.command(canonicalNameAndArgs));
  for (const alias of hiddenAliases) {
    configure((alias.parent ?? parent).command(alias.nameAndArgs, { hidden: true }));
  }
  return canonical;
}

/**
 * Register a canonical visible Commander subcommand group and one or more hidden
 * legacy group names (such as former plural group names) wired to the exact same
 * child command tree.
 */
export function registerGroupWithHiddenAliases(
  parent: Command,
  canonicalName: string,
  description: string,
  registerChildren: (group: Command) => void,
  hiddenNames: readonly string[],
): Command {
  const canonical = parent.command(canonicalName).description(description);
  registerChildren(canonical);

  for (const legacyName of hiddenNames) {
    const legacy = parent.command(legacyName, { hidden: true }).description(description);
    registerChildren(legacy);
  }

  return canonical;
}
