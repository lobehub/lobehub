import { describe, expect, it } from 'vitest';

import { ToolSchema } from './responses.type';

describe('ToolSchema hosted tools', () => {
  it.each(['lobe-calculator', 'builtin-calculator', 'lobe-web-browsing'])('accepts %s', (type) => {
    expect(ToolSchema.parse({ type })).toEqual({ type });
  });

  it.each(['calculator', 'web_search', 'my-builtin-tool'])('rejects %s', (type) => {
    expect(ToolSchema.safeParse({ type }).success).toBe(false);
  });
});
