import { describe, expect, it } from 'vitest';

import { formatEnvLines } from './formatEnvLines';

describe('formatEnvLines', () => {
  it('returns undefined when there is nothing to show', () => {
    expect(formatEnvLines(undefined)).toBeUndefined();
    expect(formatEnvLines({})).toBeUndefined();
    expect(formatEnvLines(['A=1'])).toBeUndefined();
    expect(formatEnvLines('A=1')).toBeUndefined();
  });

  it('renders one KEY=value line per variable', () => {
    expect(formatEnvLines({ DEBUG: 'app:*', NODE_ENV: 'production' })).toBe(
      'DEBUG="app:*"\nNODE_ENV=production',
    );
  });

  it('quotes values that contain spaces, quotes, newlines or are empty', () => {
    expect(
      formatEnvLines({
        EMPTY: '',
        MULTI: 'a\nb',
        NODE_OPTIONS: '--require /tmp/x.js',
        QUOTED: 'say "hi"',
      }),
    ).toBe(
      [
        'EMPTY=""',
        'MULTI="a\\nb"',
        'NODE_OPTIONS="--require /tmp/x.js"',
        'QUOTED="say \\"hi\\""',
      ].join('\n'),
    );
  });

  it('quotes keys that are not plain identifiers', () => {
    expect(formatEnvLines({ 'A=1\nNODE_OPTIONS': 'x' })).toBe('"A=1\\nNODE_OPTIONS"=x');
  });

  it('stringifies non-string values instead of hiding them', () => {
    expect(formatEnvLines({ COUNT: 3, FLAG: true })).toBe('COUNT=3\nFLAG=true');
  });
});
