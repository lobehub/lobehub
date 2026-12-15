import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';

import { createProgram } from './program';
import { getCompletionCandidates } from './utils/completion';

type HiddenCommand = Command & { _actionHandler?: unknown; _hidden?: boolean };

const findChild = (parent: Command, segment: string): HiddenCommand | undefined =>
  parent.commands.find((cmd) => cmd.name() === segment || cmd.aliases().includes(segment)) as
    HiddenCommand | undefined;

const resolvePath = (root: Command, path: readonly string[]): HiddenCommand | undefined => {
  let current: HiddenCommand = root;
  for (const segment of path) {
    const next = findChild(current, segment);
    if (!next) return undefined;
    current = next;
  }
  return current;
};

const isVisibleChild = (parent: Command, name: string): boolean =>
  parent
    .createHelp()
    .visibleCommands(parent)
    .some((cmd) => cmd.name() === name);

const walkVisibleCommands = (
  cmd: Command,
  prefix: string[] = [],
): Array<{ command: Command; path: string[] }> => {
  const results: Array<{ command: Command; path: string[] }> = [];
  for (const sub of cmd.createHelp().visibleCommands(cmd)) {
    if (sub.name() === 'help') continue;
    const nextPath = [...prefix, sub.name()];
    results.push({ command: sub, path: nextPath });
    results.push(...walkVisibleCommands(sub, nextPath));
  }
  return results;
};

const optionMetadata = (cmd: Command) =>
  cmd.options
    .map((opt) => ({
      defaultValue: opt.defaultValue,
      flags: opt.flags,
      mandatory: opt.mandatory,
    }))
    .sort((a, b) => a.flags.localeCompare(b.flags));

const argumentMetadata = (cmd: Command) =>
  cmd.registeredArguments.map((arg) => ({
    name: arg.name(),
    required: arg.required,
    variadic: arg.variadic,
  }));

describe('CLI command naming & alias contract', () => {
  const program = createProgram();

  it('uses lowercase kebab-case for every visible command in the assembled tree', () => {
    const visible = walkVisibleCommands(program);
    expect(visible.length).toBeGreaterThan(200);

    for (const { path } of visible) {
      const leaf = path.at(-1)!;
      expect(leaf, `lh ${path.join(' ')}`).toMatch(/^[a-z][a-z0-9-]*$/);
    }
  });

  it('keeps internal plumbing commands hidden from help, man, and completion', () => {
    const internalPaths = [
      ['tool-worker'],
      ['__complete'],
      ['device', 'exec-serve'],
      ['device', 'bridge'],
      ['term', 'host'],
    ] as const;

    for (const path of internalPaths) {
      const parent = resolvePath(program, path.slice(0, -1));
      const leaf = path.at(-1)!;
      const target = resolvePath(program, path);

      expect(target, `lh ${path.join(' ')} must still be registered`).toBeDefined();
      expect(target?._hidden, `lh ${path.join(' ')} must be hidden`).toBe(true);
      expect(isVisibleChild(parent!, leaf), `lh ${path.join(' ')} must not be visible`).toBe(false);
    }

    const topCompletions = getCompletionCandidates(program, [''], 0);
    expect(topCompletions).not.toContain('tool-worker');
    expect(topCompletions).not.toContain('__complete');
  });

  it('exposes every standardized canonical command visibly and preserves hidden legacy aliases with identical options, arguments, and handlers', () => {
    const pairs: Array<{ canonical: readonly string[]; legacy: readonly string[] }> = [
      // kb
      { canonical: ['kb', 'file', 'add'], legacy: ['kb', 'add-files'] },
      { canonical: ['kb', 'file', 'remove'], legacy: ['kb', 'remove-files'] },
      { canonical: ['kb', 'doc', 'create'], legacy: ['kb', 'create-doc'] },
      // agent
      { canonical: ['agent', 'file', 'list'], legacy: ['agent', 'kb-files'] },
      { canonical: ['agent', 'file', 'add'], legacy: ['agent', 'add-file'] },
      { canonical: ['agent', 'file', 'remove'], legacy: ['agent', 'remove-file'] },
      { canonical: ['agent', 'file', 'toggle'], legacy: ['agent', 'toggle-file'] },
      { canonical: ['agent', 'kb', 'add'], legacy: ['agent', 'add-kb'] },
      { canonical: ['agent', 'kb', 'remove'], legacy: ['agent', 'remove-kb'] },
      { canonical: ['agent', 'kb', 'toggle'], legacy: ['agent', 'toggle-kb'] },
      // agent-group
      { canonical: ['agent-group', 'agent', 'add'], legacy: ['agent-group', 'add-agents'] },
      { canonical: ['agent-group', 'agent', 'remove'], legacy: ['agent-group', 'remove-agents'] },
      // doc
      { canonical: ['doc', 'topic', 'link'], legacy: ['doc', 'link-topic'] },
      { canonical: ['doc', 'topic', 'list'], legacy: ['doc', 'topic-docs'] },
      // skill
      { canonical: ['skill', 'resource', 'list'], legacy: ['skill', 'resources'] },
      { canonical: ['skill', 'resource', 'read'], legacy: ['skill', 'read-resource'] },
      // workspace
      { canonical: ['workspace', 'edit'], legacy: ['workspace', 'update'] },
      { canonical: ['workspace', 'member', 'list'], legacy: ['workspace', 'members'] },
      { canonical: ['workspace', 'member', 'edit'], legacy: ['workspace', 'member', 'update'] },
      { canonical: ['workspace', 'invitation', 'create'], legacy: ['workspace', 'invite'] },
      { canonical: ['workspace', 'invitation', 'list'], legacy: ['workspace', 'invitations'] },
      // artboard
      { canonical: ['artboard', 'edit'], legacy: ['artboard', 'update'] },
      { canonical: ['artboard', 'file', 'list'], legacy: ['artboard', 'files', 'list'] },
      { canonical: ['artboard', 'file', 'read'], legacy: ['artboard', 'files', 'read'] },
      { canonical: ['artboard', 'file', 'write'], legacy: ['artboard', 'files', 'write'] },
      { canonical: ['artboard', 'file', 'delete'], legacy: ['artboard', 'files', 'rm'] },
      { canonical: ['artboard', 'file', 'delete'], legacy: ['artboard', 'files', 'delete'] },
      { canonical: ['artboard', 'comment', 'list'], legacy: ['artboard', 'comments'] },
      { canonical: ['artboard', 'comment', 'reply'], legacy: ['artboard', 'reply'] },
      { canonical: ['artboard', 'comment', 'resolve'], legacy: ['artboard', 'resolve'] },
      { canonical: ['artboard', 'comment', 'ask'], legacy: ['artboard', 'ask'] },
      // bot
      { canonical: ['bot', 'edit'], legacy: ['bot', 'update'] },
      { canonical: ['bot', 'watch-keyword', 'list'], legacy: ['bot', 'watch-keywords', 'list'] },
      { canonical: ['bot', 'watch-keyword', 'add'], legacy: ['bot', 'watch-keywords', 'add'] },
      {
        canonical: ['bot', 'watch-keyword', 'remove'],
        legacy: ['bot', 'watch-keywords', 'remove'],
      },
      { canonical: ['bot', 'watch-keyword', 'clear'], legacy: ['bot', 'watch-keywords', 'clear'] },
      { canonical: ['bot', 'messenger', 'list'], legacy: ['bot', 'messengers', 'list'] },
      { canonical: ['bot', 'messenger', 'view'], legacy: ['bot', 'messengers', 'view'] },
      {
        canonical: ['bot', 'messenger', 'uninstall'],
        legacy: ['bot', 'messengers', 'uninstall'],
      },
      {
        canonical: ['bot', 'messenger', 'platforms'],
        legacy: ['bot', 'messengers', 'platforms'],
      },
      {
        canonical: ['bot', 'messenger', 'link', 'list'],
        legacy: ['bot', 'messengers', 'links', 'list'],
      },
      {
        canonical: ['bot', 'messenger', 'link', 'list'],
        legacy: ['bot', 'messenger', 'links', 'list'],
      },
      {
        canonical: ['bot', 'messenger', 'link', 'list'],
        legacy: ['bot', 'messengers', 'link', 'list'],
      },
      {
        canonical: ['bot', 'messenger', 'link', 'view'],
        legacy: ['bot', 'messengers', 'links', 'view'],
      },
      {
        canonical: ['bot', 'messenger', 'link', 'set-agent'],
        legacy: ['bot', 'messengers', 'links', 'set-agent'],
      },
      {
        canonical: ['bot', 'messenger', 'link', 'unlink'],
        legacy: ['bot', 'messengers', 'links', 'unlink'],
      },
      // goal
      { canonical: ['goal', 'view'], legacy: ['goal', 'show'] },
      { canonical: ['goal', 'view'], legacy: ['goal', 'graph'] },
      { canonical: ['goal', 'node', 'add'], legacy: ['goal', 'add-node'] },
      { canonical: ['goal', 'node', 'retire'], legacy: ['goal', 'retire'] },
      { canonical: ['goal', 'edge', 'add'], legacy: ['goal', 'add-edge'] },
      { canonical: ['goal', 'edge', 'remove'], legacy: ['goal', 'remove-edge'] },
      // task review criterion
      {
        canonical: ['task', 'review', 'criterion', 'list'],
        legacy: ['task', 'review', 'criteria', 'list'],
      },
      {
        canonical: ['task', 'review', 'criterion', 'add'],
        legacy: ['task', 'review', 'criteria', 'add'],
      },
      {
        canonical: ['task', 'review', 'criterion', 'remove'],
        legacy: ['task', 'review', 'criteria', 'rm'],
      },
      // CRUD verb standardization
      { canonical: ['device', 'view'], legacy: ['device', 'info'] },
      { canonical: ['user', 'view'], legacy: ['user', 'info'] },
      { canonical: ['work', 'edit'], legacy: ['work', 'update'] },
      { canonical: ['notification', 'edit'], legacy: ['notification', 'update'] },
    ];

    for (const { canonical, legacy } of pairs) {
      const canonicalCmd = resolvePath(program, canonical);
      const legacyCmd = resolvePath(program, legacy);

      expect(canonicalCmd, `canonical lh ${canonical.join(' ')}`).toBeDefined();
      expect(legacyCmd, `legacy lh ${legacy.join(' ')}`).toBeDefined();
      expect(
        canonicalCmd?._actionHandler,
        `action handler on lh ${canonical.join(' ')}`,
      ).toBeTypeOf('function');
      expect(legacyCmd?._actionHandler, `action handler on lh ${legacy.join(' ')}`).toBeTypeOf(
        'function',
      );

      // Every segment along the canonical path must be visible.
      for (let i = 0; i < canonical.length; i++) {
        const parent = resolvePath(program, canonical.slice(0, i))!;
        expect(
          isVisibleChild(parent, canonical[i]),
          `canonical segment "${canonical[i]}" in lh ${canonical.join(' ')} must be visible`,
        ).toBe(true);
      }

      // At least one segment along the legacy path must be hidden so it stays out of help/man/completion.
      const hasHiddenSegment = legacy.some((_, i) => {
        const seg = resolvePath(program, legacy.slice(0, i + 1));
        return seg?._hidden === true;
      });
      expect(hasHiddenSegment, `legacy lh ${legacy.join(' ')} must be hidden`).toBe(true);

      // Options (flags, mandatory, defaults) and positional arguments (name, required, variadic) must match 1-to-1.
      expect(optionMetadata(legacyCmd!), `options parity for lh ${legacy.join(' ')}`).toEqual(
        optionMetadata(canonicalCmd!),
      );
      expect(argumentMetadata(legacyCmd!), `argument parity for lh ${legacy.join(' ')}`).toEqual(
        argumentMetadata(canonicalCmd!),
      );
    }
  });

  it('excludes hidden legacy aliases from subcommand shell completions', () => {
    expect(getCompletionCandidates(program, ['kb', ''], 1)).not.toContain('add-files');
    expect(getCompletionCandidates(program, ['kb', ''], 1)).toContain('file');
    expect(getCompletionCandidates(program, ['artboard', ''], 1)).not.toContain('files');
    expect(getCompletionCandidates(program, ['artboard', ''], 1)).toContain('file');
    expect(getCompletionCandidates(program, ['bot', ''], 1)).not.toContain('messengers');
    expect(getCompletionCandidates(program, ['bot', ''], 1)).not.toContain('watch-keywords');
    expect(getCompletionCandidates(program, ['bot', ''], 1)).toContain('messenger');
    expect(getCompletionCandidates(program, ['goal', ''], 1)).not.toContain('add-edge');
    expect(getCompletionCandidates(program, ['goal', ''], 1)).toContain('edge');
    expect(getCompletionCandidates(program, ['workspace', ''], 1)).not.toContain('members');
    expect(getCompletionCandidates(program, ['workspace', ''], 1)).toContain('member');
  });

  it('supports short verb aliases on visible full canonical verb names', () => {
    const shortAliases: Array<{ canonical: readonly string[]; short: readonly string[] }> = [
      { canonical: ['artboard', 'file', 'delete'], short: ['artboard', 'file', 'rm'] },
      { canonical: ['task', 'dep', 'remove'], short: ['task', 'dep', 'rm'] },
      {
        canonical: ['task', 'review', 'criterion', 'remove'],
        short: ['task', 'review', 'criterion', 'rm'],
      },
      { canonical: ['task', 'doc', 'move'], short: ['task', 'doc', 'mv'] },
    ];

    for (const { canonical, short } of shortAliases) {
      const parent = resolvePath(program, canonical.slice(0, -1))!;
      const canonicalCmd = resolvePath(program, canonical);
      const shortCmd = resolvePath(program, short);
      expect(canonicalCmd, `lh ${canonical.join(' ')}`).toBeDefined();
      expect(isVisibleChild(parent, canonical.at(-1)!), `lh ${canonical.join(' ')} visible`).toBe(
        true,
      );
      expect(shortCmd, `lh ${short.join(' ')}`).toBe(canonicalCmd);
    }
  });
});
