/// <reference types="node" />

/**
 * File-size gate for hooks and CI: `size-gate.ts --staged` (pre-commit, base
 * `HEAD`) or `size-gate.ts --base <ref>` (CI, base = merge base with `<ref>`).
 * While a merge is being committed, `--staged` only inspects files whose
 * staged content differs from every merged parent (see `mergeOwnFiles`).
 *
 * Unlike `bun run check`, it only inspects the host repo's own files: a
 * mounted sub-repo commits through its own hook and runs its own CI. Rules
 * live in `fileSize.ts` and `.agents/skills/source-layout/SKILL.md` §3.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { git, run } from './exec';
import { checkFileSizes } from './fileSize';
import { rootDir, setConfig } from './paths';
import type { CheckConfig } from './types';

const USAGE = 'Usage: size-gate.ts --staged | --base <ref>';

/**
 * Keep the staged files that differ from every merged parent. A merge commit
 * stages the other branch's changes too, but a file whose staged content
 * equals a merged parent's version came in unchanged from that branch: its
 * size is that branch's change, gated where it was made. Without this, merging
 * the base branch into a PR blames the PR for files only the base touched.
 */
export const mergeOwnFiles = (staged: string[], changedFromMergeHeads: string[][]) =>
  changedFromMergeHeads.reduce(
    (files, changed) => {
      const differs = new Set(changed);
      return files.filter((file) => differs.has(file));
    },
    [...staged],
  );

/** Commits being merged into `HEAD` (several for an octopus merge); empty outside a merge. */
const readMergeHeads = async (): Promise<string[]> => {
  const gitPath = await run('git', ['rev-parse', '--git-path', 'MERGE_HEAD'], rootDir());
  if (gitPath.code !== 0) return [];

  const content = await readFile(path.resolve(rootDir(), gitPath.stdout.trim()), 'utf8').catch(
    () => '',
  );
  return content
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
};

const stagedFiles = async () => {
  const staged = await git(['diff', '--cached', '--name-only', '--diff-filter=d']);
  const mergeHeads = await readMergeHeads();
  if (mergeHeads.length === 0) return staged;

  const changed = await Promise.all(
    mergeHeads.map((head) => git(['diff', '--cached', '--name-only', head])),
  );
  return mergeOwnFiles(staged, changed);
};

export const runSizeGate = async (config: CheckConfig) => {
  const args = process.argv.slice(2);
  const staged = args.includes('--staged');
  const baseArg = args.indexOf('--base');
  const baseRef = staged ? 'HEAD' : baseArg === -1 ? undefined : args[baseArg + 1];
  const host = config.repos.find((repo) => repo.dir === '');
  if (!baseRef || !host) {
    console.error(USAGE);
    process.exit(2);
  }

  setConfig({ ...config, repos: [{ ...host, baseRef }] });

  const files = staged
    ? await stagedFiles()
    : await git(['diff', '--name-only', '--diff-filter=d', `${baseRef}...HEAD`]);
  const { advisories, errors } = await checkFileSizes(files);

  // GitHub Actions turns these lines into annotations on the PR diff.
  const annotate = process.env.GITHUB_ACTIONS === 'true';
  for (const message of advisories)
    console.log(annotate ? `::warning::${message}` : `⚠ ${message}`);
  for (const message of errors) console.log(annotate ? `::error::${message}` : `✗ ${message}`);

  if (errors.length > 0) process.exit(1);
  console.log(`✓ file size: ${files.length} changed files within limits`);
};
