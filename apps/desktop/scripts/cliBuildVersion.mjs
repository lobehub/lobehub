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
 * whose code the bundle includes. Shallow CI checkouts have neither the tags nor
 * the history to tell which tags are ancestors of HEAD, so they first fetch the
 * commit graph and tags (treeless, a few seconds); a remote tag is never trusted
 * on name alone, since a newer release may not be in this source. Without git or
 * network it falls back to the baseline.
 */
export function resolveCliBuildVersion({ cwd, pkgVersion, git = runGit(cwd) }) {
  const read = (args) => {
    try {
      return git(args);
    } catch {
      return '';
    }
  };
  const merged = () =>
    highest(
      read(['tag', '--merged', 'HEAD', '--list', `${TAG_PREFIX}*`])
        .split('\n')
        .map((line) => line.trim().slice(TAG_PREFIX.length)),
    );
  let tagged = merged();
  if (!tagged && read(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    read(['fetch', '--quiet', '--filter=tree:0', '--unshallow', '--tags', 'origin']);
    tagged = merged();
  }
  if (!tagged || !STABLE.test(pkgVersion)) return pkgVersion;
  return compare(tagged, pkgVersion) > 0 ? tagged : pkgVersion;
}
