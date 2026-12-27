import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { honoNativeExternals } from '../apps/server/honoExternals';

export const resolveInstalledVersion = (name: string, fromDir: string): string | undefined => {
  let dir = fromDir;
  for (;;) {
    const manifest = path.join(dir, 'node_modules', name, 'package.json');
    if (existsSync(manifest)) {
      const installed = JSON.parse(readFileSync(manifest, 'utf8')) as {
        name: string;
        version: string;
      };
      return installed.name === name
        ? installed.version
        : `npm:${installed.name}@${installed.version}`;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
};

export const patchedDependenciesFor = (names: Set<string>, patchesDir: string) => {
  const patched: Record<string, string> = {};
  if (!existsSync(patchesDir)) return patched;
  for (const file of readdirSync(patchesDir)) {
    if (!file.endsWith('.patch')) continue;
    const name = file.slice(0, -'.patch'.length).replace('__', '/');
    if (names.has(name)) patched[name] = `patches/${file}`;
  }
  return patched;
};

// pnpm 12 fails an install whose dependencies have build scripts it was not told about, so the
// runtime install repeats the workspace's allowBuilds decision for every package it pins.
export const allowBuildsFor = (names: Set<string>, workspaceFile: string) => {
  const allow: Record<string, boolean> = {};
  if (!existsSync(workspaceFile)) return allow;
  const lines = readFileSync(workspaceFile, 'utf8').split('\n');
  const start = lines.indexOf('allowBuilds:');
  if (start === -1) return allow;
  for (const line of lines.slice(start + 1)) {
    const match = line.match(/^\s+['"]?([^'":]+)['"]?:\s*(true|false)\s*$/);
    if (!match) break;
    if (names.has(match[1]!)) allow[match[1]!] = match[2] === 'true';
  }
  return allow;
};

export const packageManagerOf = (workspaceFile: string): string | undefined => {
  const rootManifest = path.join(path.dirname(workspaceFile), 'package.json');
  if (!existsSync(rootManifest)) return;
  return JSON.parse(readFileSync(rootManifest, 'utf8')).packageManager as string | undefined;
};

export interface RuntimeManifest {
  allowBuilds: Record<string, boolean>;
  dependencies: Record<string, string>;
  missing: string[];
  packageManager?: string;
  patchedDependencies: Record<string, string>;
}

export const buildRuntimeManifest = (
  externals: string[],
  fromDir: string,
  patchesDir: string,
  workspaceFile: string,
): RuntimeManifest => {
  const dependencies: Record<string, string> = {};
  const missing: string[] = [];
  for (const name of [...externals].sort()) {
    const version = resolveInstalledVersion(name, fromDir);
    if (version) dependencies[name] = version;
    else missing.push(name);
  }

  const names = new Set(Object.keys(dependencies));
  return {
    allowBuilds: allowBuildsFor(names, workspaceFile),
    dependencies,
    missing,
    packageManager: packageManagerOf(workspaceFile),
    patchedDependencies: patchedDependenciesFor(names, patchesDir),
  };
};

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
  const args = process.argv.slice(2);
  const option = (flag: string) => {
    const index = args.indexOf(flag);
    return index === -1 ? undefined : args[index + 1];
  };
  const distDir = path.resolve(option('--dist') ?? 'apps/server/dist');
  const outDir = path.resolve(option('--out') ?? 'apps/server/runtime');
  const patchesDir = path.resolve(option('--patches') ?? 'patches');
  const workspaceFile = path.resolve(option('--workspace') ?? 'pnpm-workspace.yaml');
  const extras = option('--with')?.split(',').filter(Boolean) ?? [];

  const { allowBuilds, dependencies, missing, packageManager, patchedDependencies } =
    buildRuntimeManifest([...honoNativeExternals, ...extras], distDir, patchesDir, workspaceFile);
  writeFileSync(
    path.join(outDir, 'package.json'),
    JSON.stringify(
      { name: 'lobe-hono-runtime', private: true, type: 'module', packageManager, dependencies },
      null,
      2,
    ) + '\n',
  );
  writeFileSync(
    path.join(outDir, 'pnpm-workspace.yaml'),
    [
      'allowBuilds:',
      ...Object.entries(allowBuilds).map(([name, allowed]) => `  '${name}': ${allowed}`),
      'patchedDependencies:',
      ...Object.entries(patchedDependencies).map(([name, file]) => `  '${name}': ${file}`),
      '',
    ].join('\n'),
  );

  const count = Object.keys(dependencies).length;
  console.log(`hono runtime deps: ${count} packages → ${path.join(outDir, 'package.json')}`);
  if (missing.length > 0) console.warn(`not installed, skipped: ${missing.join(', ')}`);
}
