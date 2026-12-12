import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * `promptVersion` carries only the version: `scenario` already names the workflow, so a prefix
 * such as `duty-v4` splits one cohort into labels no dashboard groups together.
 */
const VERSION_FORMAT = /^v\d+(\.\d+)?$/;

const DECLARATION = /export const (\w+_PROMPT_VERSION)\s*=\s*'([^']*)'/g;

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [file] : [];
  });

describe('prompt versions', () => {
  const versions = sourceFiles(__dirname).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(DECLARATION)].map(([, name, value]) => ({
      name: `${path.relative(__dirname, file)} ${name}`,
      value,
    })),
  );

  it('finds the declared versions', () => {
    expect(versions.length).toBeGreaterThan(20);
  });

  it('formats every version as v<major> or v<major>.<minor>', () => {
    for (const { name, value } of versions) expect(value, name).toMatch(VERSION_FORMAT);
  });
});
