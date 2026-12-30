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

export interface ComposioToolkitAction {
  description: string;
  inputSchema: Record<string, unknown>;
  name: string;
}

/**
 * The toolkit's tools as this app stores them. Read from the raw definitions
 * (`slug` / `inputParameters`), not from `tools.get()`: that one returns
 * provider-wrapped tools whose name and parameters live under `.function`, so
 * every tool would come back unnamed and without a schema.
 */
export const listComposioToolkitActions = async (
  ...args: Parameters<typeof listComposioToolkitTools>
): Promise<ComposioToolkitAction[]> => {
  const items: any = await listComposioToolkitTools(...args);
  if (!Array.isArray(items)) return [];
  return items.map((tool: any) => ({
    description: tool.description || '',
    inputSchema: tool.inputParameters || tool.inputSchema || { properties: {}, type: 'object' },
    name: tool.slug || tool.name || '',
  }));
};
