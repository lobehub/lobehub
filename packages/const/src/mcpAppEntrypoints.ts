import { resolveMcpUiToolMeta } from './mcpUiMeta';

export interface McpAppThreadEntry {
  icon?: string;
  /** Links the app opens in its own view: see {@link matchesLinkPrefix}. */
  linkPrefixes?: string[];
  title: string;
  toolName: string;
}

interface EntryTool {
  _meta?: unknown;
  annotations?: { title?: string };
  icons?: { src: string }[];
  name: string;
  title?: string;
}

/** Whether a link is on the prefix's origin and under its folder. */
export const matchesLinkPrefix = (link: string, prefix: string): boolean => {
  if (!URL.canParse(link) || !URL.canParse(prefix)) return false;
  const [target, base] = [new URL(link), new URL(prefix)];
  return target.origin === base.origin && target.pathname.startsWith(base.pathname);
};

/** Called only with the feature gate; disabled discovery never reads extensions. */
export const getMcpAppEntrypoints = (
  tools: readonly EntryTool[],
  enabled = false,
  serverIcons?: { src: string }[],
): McpAppThreadEntry[] => {
  if (!enabled) return [];
  return tools.flatMap((tool) => {
    const meta = resolveMcpUiToolMeta(tool._meta);
    if (!meta.resourceUri || !meta.entrypoints?.some((entry) => entry.type === 'thread')) return [];
    const links = meta.entrypoints.find((entry) => entry.type === 'link');
    return [
      {
        ...(links && { linkPrefixes: links.prefixes }),
        icon: tool.icons?.[0]?.src ?? serverIcons?.[0]?.src,
        title: tool.title || tool.annotations?.title || tool.name,
        toolName: tool.name,
      },
    ];
  });
};

/** Live tools/list validation, independent of model/app visibility. */
export const isMcpThreadEntrypoint = (
  meta: ReturnType<typeof resolveMcpUiToolMeta> | undefined,
): boolean => !!meta?.resourceUri && !!meta.entrypoints?.some((entry) => entry.type === 'thread');
