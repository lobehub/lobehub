import { execFileSync } from 'node:child_process';

const TAG_PREFIX = 'cli-release/v';
const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;

const compare = (a, b) => {
  const left = a.match(STABLE).slice(1).map(Number);
  const right = b.match(STABLE).slice(1).map(Number);
  for (const [i, n] of left.entries()) if (n !== right[i]) return n > right[i] ? 1 : -1;
  return 0;
};

const highest = (versions) =>
  versions
    .filter((v) => STABLE.test(v))
    .sort(compare)
    .at(-1);

const runGit = (cwd) => (args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/**
 * The version an embedded (desktop core) CLI build reports.
 *
 * `apps/cli/package.json` is only a development baseline: Release CLI picks the
 * real version in CI and never commits it back, so a bundle stamped from the
 * checked-in file reports a version far behind npm (`0.0.78` while npm is on
 * `0.0.4xx`). Every release reserves a `cli-release/v<version>` tag on its source
 * commit, so the highest such tag this checkout contains is the newest release
 * whose code the bundle includes. Shallow CI checkouts have no tags, so they ask
 * the remote instead. Without git or network it falls back to the baseline.
 */
export function resolveCliBuildVersion({ cwd, pkgVersion, git = runGit(cwd) }) {
  const read = (args) => {
    try {
      return git(args);
    } catch {
      return '';
    }
  };
  const local = read(['tag', '--merged', 'HEAD', '--list', `${TAG_PREFIX}*`])
    .split('\n')
    .map((line) => line.trim().slice(TAG_PREFIX.length));
  let tagged = highest(local);
  if (!tagged) {
    const remote = read(['ls-remote', '--tags', 'origin', `refs/tags/${TAG_PREFIX}*`])
      .split('\n')
      .map((line) => line.split('refs/tags/')[1]?.trim().slice(TAG_PREFIX.length) ?? '');
    tagged = highest(remote);
  }
  if (!tagged || !STABLE.test(pkgVersion)) return pkgVersion;
  return compare(tagged, pkgVersion) > 0 ? tagged : pkgVersion;
}
