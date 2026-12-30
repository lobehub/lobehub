import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseControlMessage, parseInputMessage, parseStatsReport } from '../protocol';

// Shared with the native Mac package (apps/stream-mac): both sides parse every file here, so a
// change to the wire protocol on one side fails the other's tests until both agree.
const root = path.join(__dirname, '../__fixtures__/protocol');
const parsers = {
  control: parseControlMessage,
  input: parseInputMessage,
  stats: parseStatsReport,
} as const;

const fixtures = (dir: string) =>
  readdirSync(path.join(root, dir))
    .filter((name) => name.endsWith('.json'))
    .map((name) => [name, readFileSync(path.join(root, dir, name), 'utf8')] as const);

describe('wire protocol fixtures', () => {
  for (const [kind, parse] of Object.entries(parsers)) {
    describe(kind, () => {
      it.each(fixtures(kind))('parses %s unchanged', (_name, text) => {
        expect(parse(text)).toEqual(JSON.parse(text));
      });

      it.each(fixtures(path.join('invalid', kind)))('rejects %s', (_name, text) => {
        expect(parse(text)).toBeUndefined();
      });
    });
  }
});
