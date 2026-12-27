import { Composio } from '@composio/core';
import { describe, expect, it, vi } from 'vitest';

import { listComposioToolkitTools } from './toolkitTools';

describe('listComposioToolkitTools', () => {
  // Runs the real SDK down to its HTTP client: whether the page limit and the
  // featured filter both reach the API is decided inside the SDK.
  it('asks the API for every featured tool, not its default first page', async () => {
    const client = new Composio({ allowTracking: false, apiKey: 'test' });
    const list = vi.fn().mockResolvedValue({ items: [] });
    (client.tools as any).client = { tools: { list } };

    await listComposioToolkitTools(client, 'GOOGLEDRIVE');

    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ important: 'true', limit: 1000, toolkit_slug: 'GOOGLEDRIVE' }),
    );
  });

  it('unwraps both response shapes', async () => {
    const tools = [{ slug: 'GOOGLEDRIVE_FIND_FILE' }];
    const clientOf = (response: unknown) =>
      ({ tools: { getRawComposioTools: async () => response } }) as unknown as Composio;

    await expect(listComposioToolkitTools(clientOf(tools), 'X')).resolves.toEqual(tools);
    await expect(listComposioToolkitTools(clientOf({ items: tools }), 'X')).resolves.toEqual(tools);
    await expect(listComposioToolkitTools(clientOf(undefined), 'X')).resolves.toEqual([]);
  });
});
