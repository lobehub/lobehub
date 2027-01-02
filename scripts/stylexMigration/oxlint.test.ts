// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { defineConfig } from '@lobehub/oxlint-config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { readLegacyFiles, readPlainCssImporters } from '.';
import { escapeGlob, stylexMigrationOverrides } from './oxlint.mjs';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const oxlintBin = path.join(repoRoot, 'node_modules/.bin/oxlint');
const rule = 'stylex-migration(no-emotion-styles)';
const EMOTION_IMPORT =
  "import { createStyles } from '@lobehub/ui';\n\nexport const useStyles = createStyles;\n";

describe('stylex-migration/no-emotion-styles config', () => {
  let dir: string;

  const lintFiles = (files: string[]) => {
    for (const file of files) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), EMOTION_IMPORT);
    }
    const { stdout } = spawnSync(oxlintBin, ['-c', '.oxlintrc.json', '-f', 'json', ...files], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    const { diagnostics } = JSON.parse(stdout) as {
      diagnostics: { code?: string; filename: string }[];
    };
    return new Set(diagnostics.filter((d) => d.code === rule).map((d) => d.filename));
  };

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'stylex-migration-'));
    const config = defineConfig(
      { sortImports: false, sortKeys: false },
      ...(stylexMigrationOverrides as Parameters<typeof defineConfig>[1][]),
    );
    writeFileSync(path.join(dir, '.oxlintrc.json'), JSON.stringify(config));
  });

  afterAll(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  it('exempts every legacy file', () => {
    expect([...lintFiles(readLegacyFiles())]).toEqual([]);
  }, 120_000);

  it('escapes route segments so a listed route file is matched literally', () => {
    expect(escapeGlob('src/routes/(main)/eval/bench/[benchmarkId]/index.tsx')).toBe(
      String.raw`src/routes/\(main\)/eval/bench/\[benchmarkId\]/index.tsx`,
    );
  });

  it('applies to new source files and skips tests', () => {
    const reported = lintFiles([
      'src/features/NewFeature/index.tsx',
      'src/routes/(main)/eval/bench/[id]/New.tsx',
      'src/features/NewFeature/index.test.tsx',
    ]);

    expect(reported).toEqual(
      new Set(['src/features/NewFeature/index.tsx', 'src/routes/(main)/eval/bench/[id]/New.tsx']),
    );
  }, 120_000);
});

describe('stylex-migration/no-plain-css config', () => {
  const cssRule = 'stylex-migration(no-plain-css)';
  let dir: string;

  const lint = (files: Record<string, string>) => {
    for (const [file, source] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), source);
    }
    const { stdout } = spawnSync(
      oxlintBin,
      ['-c', '.oxlintrc.json', '-f', 'json', ...Object.keys(files)],
      { cwd: dir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
    );
    const { diagnostics } = JSON.parse(stdout) as {
      diagnostics: { code?: string; filename: string }[];
    };
    return new Set(diagnostics.filter((d) => d.code === cssRule).map((d) => d.filename));
  };

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'stylex-plain-css-'));
    const config = defineConfig(
      { sortImports: false, sortKeys: false },
      ...(stylexMigrationOverrides as Parameters<typeof defineConfig>[1][]),
    );
    writeFileSync(path.join(dir, '.oxlintrc.json'), JSON.stringify(config));
  });

  afterAll(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  it('reports relative and alias plain CSS imports, not CSS modules or package stylesheets', () => {
    const reported = lint({
      'src/features/A/relative.tsx': "import './a.css';\n",
      'src/features/A/alias.tsx': "import '@/features/A/a.css';\n",
      'src/features/A/parent.tsx': "import '../shared.css';\n",
      'src/features/A/module.tsx': "import styles from './a.module.css';\n\nexport { styles };\n",
      'src/features/A/package.tsx': "import '@lobehub/ui/style.css';\n",
      'src/features/A/a.test.tsx': "import './a.css';\n",
    });
    expect(reported).toEqual(
      new Set([
        'src/features/A/alias.tsx',
        'src/features/A/parent.tsx',
        'src/features/A/relative.tsx',
      ]),
    );
  }, 120_000);

  it('exempts every listed importer and an import disabled with a reason', () => {
    const listed = Object.fromEntries(
      readPlainCssImporters().map((file) => [file, "import './x.css';\n"]),
    );
    expect(Object.keys(listed).length).toBeGreaterThan(0);
    const reported = lint({
      ...listed,
      'src/features/B/editor.tsx':
        "// oxlint-disable-next-line stylex-migration/no-plain-css -- ProseMirror content has no slot\nimport './editor.css';\n",
    });
    expect([...reported]).toEqual([]);
  }, 120_000);
});

describe('stylex-migration/no-stylex-object-classname', () => {
  const objectRule = 'stylex-migration(no-stylex-object-classname)';
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'stylex-classname-'));
    const config = defineConfig(
      { sortImports: false, sortKeys: false },
      ...(stylexMigrationOverrides as Parameters<typeof defineConfig>[1][]),
    );
    writeFileSync(path.join(dir, '.oxlintrc.json'), JSON.stringify(config));
  });

  afterAll(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  const lines = (source: string) => {
    const file = 'src/features/Probe/index.tsx';
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), source);
    const { stdout } = spawnSync(oxlintBin, ['-c', '.oxlintrc.json', '-f', 'json', file], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const { diagnostics } = JSON.parse(stdout) as {
      diagnostics: { code?: string; labels: { span: { line: number } }[] }[];
    };
    return diagnostics.filter((d) => d.code === objectRule).map((d) => d.labels[0].span.line);
  };

  it('reports a stylex.create entry used as a class name, however it is joined', () => {
    const source = [
      "import * as stylex from '@stylexjs/stylex';",
      "import { cx } from '@lobehub/ui';",
      'const styles = stylex.create({ a: { color: "red" }, b: { color: "blue" } });',
      'export const A = ({ on }: { on: boolean }) => (',
      '  <>',
      '    <span className={styles.a} />',
      '    <span className={cx(styles.a, on && styles.b)} />',
      '    <span className={`x ${styles.a}`} />',
      '    <Tabs classNames={{ tab: styles.a }} />',
      '    <Card wrapperClassName={on ? styles.a : undefined} />',
      '    <span {...stylex.props(styles.a)} />',
      '    <span className={stylex.props(styles.a, on && styles.b).className} />',
      '  </>',
      ');',
      '',
    ].join('\n');
    expect(lines(source)).toEqual([6, 7, 7, 8, 9, 10]);
  }, 120_000);

  it('leaves emotion style objects and unrelated names alone', () => {
    const source = [
      "import { create } from '@stylexjs/stylex';",
      "import { createStaticStyles } from '@lobehub/ui';",
      'const sx = create({ a: { color: "red" } });',
      'const fallback = createStaticStyles(({ css }) => ({ a: css`color: red;` }));',
      'export const A = () => <span className={fallback.a} data-x={sx.a} />;',
      'export const B = () => <span className={sx.a} />;',
      '',
    ].join('\n');
    expect(lines(source)).toEqual([6]);
  }, 120_000);
});
