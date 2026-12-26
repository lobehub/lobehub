import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import pendingFiles from './renderSurface.pending.json';

/**
 * An expanded tool call draws one surface, `ToolResult` from
 * `@lobechat/shared-tool-ui/tool-result`. A Render that skips it, or that brings
 * its own box (a fill, an outline, a rounded border, an alert, an illustration),
 * is what made every tool look different.
 *
 * `renderSurface.pending.json` lists the files written before the rule. It only
 * gets shorter: move a file onto `ToolResult`, then delete its line.
 */
const pending: string[] = pendingFiles;

const PACKAGES = path.resolve(import.meta.dirname, '../..');

const OWN_SURFACE = [
  /<(?:Alert|Block|Empty)\b/,
  /variant=\{?["'](?:filled|outlined)["']/,
  /background(?:Color)?: [^\n]*colorFill/,
  /background: \$\{cssVar\.color(?:Fill|Bg)/,
  /border(?:Width|Radius): /,
  /border(?:-radius)?: (?:\d|\$)/,
];

/** What a Render may hand its whole body to: `ToolResult`, or another tool's Render. */
const DRAWS_FOR_IT =
  /from '(?:\.\.\/\.\.\/ToolResult|@lobechat\/(?:shared-tool-ui\/(?:ask-user|renders|tool-result)|builtin-tool-[\w-]+\/client))'/;

const EXEMPT = new Set([
  // The model draws this one: the card is the reply itself, not a view of a result.
  'builtin-tool-a2ui/src/client/Render/index.tsx',
  // Adapts a Render, draws nothing.
  'builtin-tool-claude-code/src/client/Streaming/wrapRender.tsx',
]);

const isSurfaceFile = (file: string) =>
  !EXEMPT.has(file) &&
  file.endsWith('.tsx') &&
  !file.endsWith('.test.tsx') &&
  (/\/client\/(?:Render|Streaming)\//.test(file) ||
    file.startsWith('shared-tool-ui/src/Render/') ||
    /^builtin-tools\/src\/.*(?:Render|kimiCode\/index)\.tsx$/.test(file));

/** One component per API: `Render/CreateTask/index.tsx` or `Render/CreateTask.tsx`. */
const isEntry = (file: string) =>
  /\/(?:Render|Streaming)\/(?:\w+\/index|\w+)\.tsx$/.test(file) || file.endsWith('Render.tsx');

const resolveLocal = (from: string, specifier: string) => {
  const base = path.resolve(path.dirname(from), specifier);
  return [
    `${base}.tsx`,
    path.join(base, 'index.tsx'),
    `${base}.ts`,
    path.join(base, 'index.ts'),
  ].find((candidate) => existsSync(candidate));
};

const reachesToolResult = (file: string, seen = new Set<string>()): boolean => {
  if (seen.has(file)) return false;
  seen.add(file);

  const source = readFileSync(file, 'utf8');
  if (DRAWS_FOR_IT.test(source)) return true;

  return [...source.matchAll(/from '(\.[^']+)'/g)].some(([, specifier]) => {
    const target = resolveLocal(file, specifier);
    return !!target && reachesToolResult(target, seen);
  });
};

const listOffenders = () =>
  readdirSync(PACKAGES, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^(?:builtin-tool|shared-tool-ui)/.test(entry.name))
    .flatMap(({ name }) =>
      readdirSync(path.join(PACKAGES, name, 'src'), { recursive: true }).map((file) =>
        path.posix.join(name, 'src', String(file).split(path.sep).join('/')),
      ),
    )
    .filter(isSurfaceFile)
    .filter((file) => {
      const absolute = path.join(PACKAGES, file);
      const source = readFileSync(absolute, 'utf8');
      return (
        OWN_SURFACE.some((pattern) => pattern.test(source)) ||
        (isEntry(file) && !reachesToolResult(absolute))
      );
    })
    .sort();

describe('expanded tool results', () => {
  const offenders = listOffenders();

  it('puts every new Render and Streaming on ToolResult, with no surface of its own', () => {
    expect(offenders.filter((file) => !pending.includes(file))).toEqual([]);
  });

  it('drops a file from the pending list once it is on ToolResult', () => {
    expect(pending.filter((file) => !offenders.includes(file))).toEqual([]);
  });
});
