import { describe, expect, it } from 'vitest';

import { isSafeMarketPathParam, marketPathParam } from './pathParam';

describe('isSafeMarketPathParam', () => {
  it.each([
    'github.acme.skill-a',
    'lobehub/web-search',
    '@modelcontextprotocol/server-github',
    'deepseek-ai/DeepSeek-V3.1',
    'qwen3:8b',
    '1.0.0-beta.1',
    'my_agent+v2',
  ])('accepts %s', (value) => {
    expect(isSafeMarketPathParam(value)).toBe(true);
  });

  // Probes seen against market.* on 2026-12-21: each would re-route the server-side Market request.
  it.each([
    '../user/creds/kv?',
    '../../admin/plugins/env/1?',
    'a/../../admin',
    '..',
    '.',
    './x',
    'x?y=1',
    'x#frag',
    '%2e%2e/user',
    '..%2fuser',
    'a\\..\\b',
    "' OR '1'='1",
    'a b',
    'a\nb',
    '/leading',
    'trailing/',
    'a//b',
    '',
    'x'.repeat(257),
  ])('rejects %j', (value) => {
    expect(isSafeMarketPathParam(value)).toBe(false);
  });
});

describe('marketPathParam', () => {
  it('trims before validating', () => {
    expect(marketPathParam.parse('  lobehub/web-search ')).toBe('lobehub/web-search');
  });

  it('fails parsing for a traversal probe', () => {
    expect(marketPathParam.safeParse('../user/creds/kv?').success).toBe(false);
  });
});
