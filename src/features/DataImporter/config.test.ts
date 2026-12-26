import { describe, expect, it } from 'vitest';

import { parseConfigFile } from './config';

describe('parseConfigFile', () => {
  it('returns parsed data for valid JSON', async () => {
    const file = new File(
      ['{"data":{"agents":[]},"mode":"postgres","schemaHash":"x"}'],
      'backup.json',
      {
        type: 'application/json',
      },
    );

    await expect(parseConfigFile(file)).resolves.toEqual({
      data: { data: { agents: [] }, mode: 'postgres', schemaHash: 'x' },
      success: true,
    });
  });

  it('returns a validation error instead of showing global feedback', async () => {
    const file = new File(['{"version":'], 'broken.json', { type: 'application/json' });

    const result = await parseConfigFile(file);

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeTruthy();
  });

  it.each([
    [
      'an old LobeChat-config export',
      '{"exportType":"sessions","state":{"sessions":[]},"version":7}',
    ],
    ['null', 'null'],
    ['an array data field', '{"data":[]}'],
  ])('rejects %s that has no data table map', async (_, content) => {
    const file = new File([content], 'backup.json', { type: 'application/json' });

    const result = await parseConfigFile(file);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('"data"');
      expect(result.reason).toBe('unsupportedFormat');
    }
  });
});
