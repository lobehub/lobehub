import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { localeOptions, supportLocales } from './resources';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const tokens = (value: string) =>
  (value.match(/\{\{[^{}]+\}\}|\$\{[^{}]+\}|\{\w+\}|%\w|<[^<>]+>/g) ?? []).sort();

const compare = (source: unknown, target: unknown, path: string, issues: string[]) => {
  if (typeof source === 'string') {
    if (
      typeof target !== 'string' ||
      JSON.stringify(tokens(source)) !== JSON.stringify(tokens(target))
    )
      issues.push(path);
  } else if (Array.isArray(source)) {
    if (!Array.isArray(target) || source.length !== target.length) issues.push(path);
    else
      source.forEach((value, index) => compare(value, target[index], `${path}/${index}`, issues));
  } else if (source && typeof source === 'object') {
    if (!target || typeof target !== 'object' || Array.isArray(target)) {
      issues.push(path);
      return;
    }
    const original = source as Record<string, unknown>;
    const translated = target as Record<string, unknown>;
    if (
      JSON.stringify(Object.keys(original).sort()) !==
      JSON.stringify(Object.keys(translated).sort())
    )
      issues.push(path);
    for (const key of Object.keys(original))
      compare(original[key], translated[key], `${path}/${key}`, issues);
  } else if (source !== target) issues.push(path);
};

describe('Swedish locale catalogs', () => {
  it('is available in the language picker', () => {
    expect(supportLocales).toContain('sv-SE');
    expect(localeOptions).toContainEqual({ label: 'Svenska', value: 'sv-SE' });
  });

  it.each([
    ['locales/en-US', 'locales/sv-SE'],
    ['apps/desktop/resources/locales/en', 'apps/desktop/resources/locales/sv-SE'],
  ])('matches the source catalog and interpolation tokens in %s', (source, target) => {
    const files = (directory: string) =>
      readdirSync(path.join(root, directory))
        .filter((file) => file.endsWith('.json'))
        .sort();
    const sourceFiles = files(source);
    expect(files(target)).toEqual(sourceFiles);
    const issues: string[] = [];
    for (const file of sourceFiles) {
      const read = (directory: string): unknown =>
        JSON.parse(readFileSync(path.join(root, directory, file), 'utf8'));
      compare(read(source), read(target), file, issues);
    }
    expect(issues).toEqual([]);
  });
});
