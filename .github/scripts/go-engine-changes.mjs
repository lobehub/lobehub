#!/usr/bin/env node
/**
 * The Go agent engine (`go/loop`) does again what the engine in TypeScript does. This decides, from
 * the files a pull request changes, whether both have to be compared, and whether it has to say why
 * Go stays as it is.
 *
 * Usage: node .github/scripts/go-engine-changes.mjs scope|check
 *   scope  writes `compare=true|false` to GITHUB_OUTPUT
 *   check  fails when code Go has a copy of changed without Go, and PR_BODY gives no reason
 * Both read the merge commit of the pull request, whose first parent is the target branch.
 *
 * Node builtins only: runs before dependencies are installed.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { EMPTY_VALUES, stripComments } = createRequire(import.meta.url)('./pr-admission-check.cjs');

const GO_ENGINE = 'go/loop/';

/** What Go has a copy of: how requests are built, how answers are read, how a run goes on. */
export const COPIED = [
  'apps/server/src/modules/AgentRuntime/',
  'apps/server/src/services/agentRuntime/',
  'packages/agent-runtime/',
  'packages/builtin-tool-local-system/',
  'packages/context-engine/',
  'packages/mecha/',
  'packages/model-runtime/',
  'packages/prompts/',
  'packages/token-estimator/',
];

/** What both engines run, or is copied by a script: the comparison alone tells whether it fits. */
export const SHARED = [
  '.github/scripts/go-engine-changes',
  '.github/workflows/go-loop-parity.yml',
  'apps/server/src/modules/Mecha/',
  'apps/server/src/modules/ModelRuntime/',
  'apps/server/src/services/agentLoop/',
  'apps/server/src/services/aiAgent/',
  'apps/server/src/services/contextReplay/',
  'packages/builtin-',
  'packages/model-bank/',
  'packages/proto/',
];

const TEST = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|\/__tests__\/|\/__snapshots__\/|\/__fixtures__\/)/;
const PROSE = /\.mdx?$/;

const isIn = (places) => (file) => places.some((place) => file.startsWith(place));
const isCode = (file) => !TEST.test(file) && !PROSE.test(file);

/** Whether the two engines have to be compared again. */
export const needsComparison = (files) =>
  files.some(
    (file) => !PROSE.test(file) && isIn([GO_ENGINE, 'go/go.', ...COPIED, ...SHARED])(file),
  );

/** `Go engine: <reason>` on a line of its own, optionally bold or in a list. */
const REASON = /^[\t ]*(?:[*-][\t ]+)?(?:\*\*)?go engine(?:\*\*)?:(.*)$/gim;

/** Why Go needs no change, or undefined. */
export const readReason = (body) => {
  for (const [, text] of stripComments(body ?? '').matchAll(REASON)) {
    const reason = text
      .replaceAll(/[*_`]/g, '')
      .trim()
      .replace(/^not needed[\s,.:;-]*/i, '');
    if (!EMPTY_VALUES.has(reason.toLowerCase())) return reason;
  }
};

/** The files of `copied` that changed without the code in `engine`, unless the description says why. */
export const findUnfollowed = (files, body, { copied = COPIED, engine = [GO_ENGINE] } = {}) => {
  if (files.some((file) => isIn(engine)(file) && !PROSE.test(file))) return [];
  const changed = files.filter((file) => isCode(file) && isIn(copied)(file));
  return changed.length > 0 && !readReason(body) ? changed : [];
};

/** What the pull request changes, from its merge commit. */
export const changedFiles = () =>
  // Without rename detection, a file that moved away is listed too.
  execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);

const main = (command) => {
  const files = changedFiles();
  if (command === 'scope') {
    const line = `compare=${needsComparison(files)}`;
    console.log(line);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
    return;
  }
  if (command !== 'check') throw new Error(`Unknown command: ${command}`);

  const unfollowed = findUnfollowed(files, process.env.PR_BODY);
  if (unfollowed.length === 0) return console.log('Go follows, or does not have to.');
  console.log(
    `::error title=Go agent engine::${unfollowed.length} changed file(s) have a copy in go/loop, which did not change. ` +
      'Make the same change there, or add a line "- Go engine: <why it needs none>" to the description of the pull request.',
  );
  for (const file of unfollowed) console.log(`  ${file}`);
  process.exitCode = 1;
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv[2]);
