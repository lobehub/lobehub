// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { agentDocumentRouter } from './index';

const parseInput = (regexp: string) => {
  const { inputs } = (agentDocumentRouter as any)._def.procedures.updateLoadRule._def;
  return inputs.at(-1).safeParse({
    agentId: 'agent-1',
    id: 'doc-1',
    rule: { regexp, rule: 'by-regexp' },
  });
};

describe('agentDocument.updateLoadRule regexp validation', () => {
  it.each(['^deploy\\s+\\w+', 'foo.*bar', 'weather|forecast|rain'])('accepts %s', (regexp) => {
    expect(parseInput(regexp).success).toBe(true);
  });

  // Every saved rule has to be evaluated the same way on the server and in the
  // browser, so patterns the matcher would skip are rejected when saving.
  it.each([
    '^(a+)+$',
    `^${'a?'.repeat(30)}b$`,
    `^${'a{0,1}'.repeat(30)}b$`,
    '^\\s*foo\\s+bar\\s*$',
    '^foo.*bar.*baz.*qux$',
    '([unclosed',
  ])('rejects %s', (regexp) => {
    const result = parseInput(regexp);
    expect(result.success).toBe(false);
    expect(result.error.issues[0].message).toMatch(/not supported for load rules/);
  });
});
