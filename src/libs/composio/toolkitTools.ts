import type { Composio } from '@composio/core';

/** The most tools the Composio API returns in one page. */
const COMPOSIO_TOOL_PAGE_LIMIT = 1000;

/**
 * List a toolkit's featured tools, unwrapped (slug + input parameters).
 *
 * Without a `limit` the API returns its first 20 tools only, so a large toolkit
 * such as Google Drive lost the ones that search and list files. A `limit`
 * makes the SDK stop asking for the featured (`important`) subset on its own,
 * so it is requested here to keep the full catalog out of the model's context.
 */
export const listComposioToolkitTools = async (
  client: Composio,
  appSlug: string,
): Promise<any[]> => {
  const response = await (client.tools as any).getRawComposioTools({
    important: true,
    limit: COMPOSIO_TOOL_PAGE_LIMIT,
    toolkits: [appSlug],
  });

  return response?.items || response || [];
};
