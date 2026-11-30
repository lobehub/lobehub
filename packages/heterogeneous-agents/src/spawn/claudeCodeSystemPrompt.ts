import { rmSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { hasCliFlag, isClaudeCodeVersionAtLeast } from './claudeCodeCli';

/**
 * First Claude Code that reads `--append-system-prompt-file`: the flag is in the
 * 2.0.33 npm build and not in 2.0.32, and no changelog entry names it. An older
 * release rejects the flag and never starts the turn.
 */
export const CLAUDE_CODE_APPEND_SYSTEM_PROMPT_FILE_MIN_VERSION = '2.0.33';

/**
 * From 2.1.265 Claude Code records the system prompt even when a launch passes a
 * system prompt flag; before it, passing one turned the record off. See
 * https://code.claude.com/docs/en/cli-reference#system-prompt-flags-in-resumed-conversations
 */
const CLAUDE_CODE_SYSTEM_PROMPT_SNAPSHOT_MIN_VERSION = '2.1.265';

const CLAUDE_CODE_APPEND_FILE_FLAG = '--append-system-prompt-file';

const CLAUDE_CODE_APPEND_FLAGS = ['--append-system-prompt', CLAUDE_CODE_APPEND_FILE_FLAG] as const;

const CLAUDE_CODE_SYSTEM_PROMPT_SNAPSHOT_FLAG = '--system-prompt-snapshot';

/** Whether a reported Claude Code version reads `--append-system-prompt-file`; unknown means no. */
export const claudeCodeAppendsSystemPromptFile = (version: string | undefined): boolean =>
  isClaudeCodeVersionAtLeast(version, CLAUDE_CODE_APPEND_SYSTEM_PROMPT_FILE_MIN_VERSION);

export interface ClaudeCodeSystemPrompt {
  /** Spawn arguments appending the file to Claude Code's own system prompt. */
  args: string[];
  /** Remove the file and its private directory. Idempotent and never throws. */
  cleanup: () => Promise<void>;
}

/**
 * Append `systemPrompt` to the system prompt of one Claude Code launch, after
 * Claude Code's own.
 *
 * The text goes through a file only the current user can read rather than
 * `--append-system-prompt`: an agent's core instruction runs to tens of
 * thousands of characters, past what a Windows command line holds, and a
 * newline is the first thing a Windows argument quoter mangles. Claude Code
 * reads the file once at startup, so the caller removes it when the process
 * exits; a synchronous `exit` hook covers the host dying first (SIGKILL aside).
 *
 * By default Claude Code records the system prompt on a conversation's first
 * request and resends that record on every resume until compaction, ignoring
 * what a later launch appends. Every launch, resumed ones included, appends the
 * current text, so from 2.1.265 it also passes `--system-prompt-snapshot off`,
 * which renders the prompt fresh on every request: an edit, or a conversation
 * that predates the text, takes effect on the next turn. Older releases already
 * stop recording once a system prompt flag is passed. Measured on 2.1.332, a
 * resume and each step of a turn still read the whole prompt from cache while
 * the text stays the same; the cache is rewritten once when it changes.
 *
 * Resolves `undefined`, adding nothing, for empty text, for a version that may
 * not read the file, and when the launch's own arguments already append a
 * system prompt: those are the user's, and before 2.1.283 Claude Code exits
 * when both forms are passed. A snapshot choice in the launch's own arguments
 * stays the only one.
 *
 * @param args the launch's own arguments.
 * @param options.version the Claude Code version the caller detected.
 */
export const prepareClaudeCodeSystemPrompt = async (
  systemPrompt: string | undefined,
  args: readonly string[] = [],
  options: { version?: string } = {},
): Promise<ClaudeCodeSystemPrompt | undefined> => {
  if (!systemPrompt?.trim()) return;
  // The run goes ahead without the text either way. Kept on console.warn like the
  // package's other degraded paths, so "the agent ignores its instruction" can be
  // told apart from a prompt problem without opting into DEBUG.
  if (!claudeCodeAppendsSystemPromptFile(options.version)) {
    console.warn(
      `[claudeCodeSystemPrompt] Not appending the system prompt: Claude Code ${options.version ?? '(version unknown)'} may not read ${CLAUDE_CODE_APPEND_FILE_FLAG} (needs ${CLAUDE_CODE_APPEND_SYSTEM_PROMPT_FILE_MIN_VERSION}+).`,
    );
    return;
  }
  if (CLAUDE_CODE_APPEND_FLAGS.some((flag) => hasCliFlag(args, flag))) {
    console.warn(
      "[claudeCodeSystemPrompt] Not appending the system prompt: the launch's own arguments already append one.",
    );
    return;
  }

  const dir = await mkdtemp(path.join(tmpdir(), 'lobehub-system-prompt-'));
  const filePath = path.join(dir, 'system-prompt.md');
  let removed = false;
  const removeSync = () => {
    if (removed) return;
    removed = true;
    try {
      rmSync(dir, { force: true, recursive: true });
    } catch {
      // best-effort
    }
  };
  process.once('exit', removeSync);

  try {
    await writeFile(filePath, systemPrompt, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  } catch (error) {
    process.off('exit', removeSync);
    removeSync();
    throw error;
  }

  const snapshotArgs =
    isClaudeCodeVersionAtLeast(options.version, CLAUDE_CODE_SYSTEM_PROMPT_SNAPSHOT_MIN_VERSION) &&
    !hasCliFlag(args, CLAUDE_CODE_SYSTEM_PROMPT_SNAPSHOT_FLAG)
      ? [CLAUDE_CODE_SYSTEM_PROMPT_SNAPSHOT_FLAG, 'off']
      : [];

  return {
    args: [CLAUDE_CODE_APPEND_FILE_FLAG, filePath, ...snapshotArgs],
    cleanup: async () => {
      process.off('exit', removeSync);
      if (removed) return;
      removed = true;
      await rm(dir, { force: true, recursive: true }).catch(() => {});
    },
  };
};
