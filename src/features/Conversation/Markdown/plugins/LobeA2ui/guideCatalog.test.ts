import { inlineVisualsPrompt } from '@lobechat/prompts';
import catalog from '@lobehub/a2ui/schema/lobehub_catalog.json';
import { describe, expect, it } from 'vitest';

type Schema = Record<string, any>;

const enumsOf = (schema: Schema | undefined, path: string, found: [string, string[]][]) => {
  if (!schema || typeof schema !== 'object') return found;
  if (Array.isArray(schema.enum)) found.push([path, schema.enum]);
  for (const [name, child] of Object.entries<Schema>(schema.properties ?? {}))
    enumsOf(child, path ? `${path}.${name}` : name, found);
  if (schema.items) enumsOf(schema.items, path, found);
  for (const key of ['oneOf', 'anyOf', 'allOf'])
    for (const child of schema[key] ?? []) enumsOf(child, path, found);
  return found;
};

const guideLineOf = (component: string) =>
  inlineVisualsPrompt.split('\n').find((line) => line.startsWith(`- ${component}(`));

describe('inline visuals guide', () => {
  it('lists only enum values the A2UI catalog accepts', () => {
    const components = (catalog as { components: Record<string, Schema> }).components;
    const mismatches: string[] = [];

    for (const [component, schema] of Object.entries(components)) {
      const line = guideLineOf(component);
      if (!line) continue;
      for (const [path, allowed] of enumsOf(schema, '', [])) {
        const prop = path.split('.').at(-1)!;
        const listed = line.match(new RegExp(`${prop}\\??: ((?:"[^"]+"\\|?)+)`))?.[1];
        if (!listed) continue;
        const values = listed
          .split('|')
          .filter(Boolean)
          .map((value) => value.replaceAll('"', ''));
        for (const value of values)
          if (!allowed.includes(value)) mismatches.push(`${component}.${path}: ${value}`);
      }
    }

    expect(mismatches).toEqual([]);
  });
});
