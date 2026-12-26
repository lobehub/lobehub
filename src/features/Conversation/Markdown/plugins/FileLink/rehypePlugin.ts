import { SKIP, visit } from 'unist-util-visit';

import { getActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { getFileLinkOrigins } from '@/helpers/fileLinkOrigin';

import { LOBE_FILE_LINK_TAG, parseFileLinkHref } from './parse';

const getNodeText = (node: any): string => {
  if (!node) return '';
  if (node.type === 'text') return String(node.value ?? '');
  if (Array.isArray(node.children)) return node.children.map(getNodeText).join('');
  return '';
};

const parseAgainstOrigins = (href: string | undefined, origins: string[]) => {
  const options = { activeWorkspaceSlug: getActiveWorkspaceSlug() };
  if (origins.length === 0) return parseFileLinkHref(href, undefined, options);

  for (const origin of origins) {
    const parsed = parseFileLinkHref(href, origin, options);
    if (parsed) return parsed;
  }

  return null;
};

/**
 * Rehype plugin that rewrites `<a href="{APP_URL}/f/:fileId">` anchors —
 * produced by assistant tool output such as code execution file export — and
 * Docs file links (`/resource/file/:fileId`, which `lh file upload` prints)
 * into a custom `<lobeFileLink>` element, so they open the in-app file
 * preview panel instead of navigating away. Must run before Link's generic
 * `rehypeLobeLink`, which would otherwise consume the same anchor first.
 */
export const rehypeFileLink = () => (tree: any) => {
  visit(tree, 'element', (node: any) => {
    if (node.tagName !== 'a') return;

    const href = node.properties?.href as string | undefined;
    const parsed = parseAgainstOrigins(href, getFileLinkOrigins());
    if (!parsed) return;

    const text = getNodeText(node).trim();
    const label = text || parsed.fileId;

    node.tagName = LOBE_FILE_LINK_TAG;
    node.children = [];
    node.properties = {
      fileId: parsed.fileId,
      linkHref: href,
      linkLabel: label,
      linkScope: parsed.scope,
      proxyHref: parsed.proxyHref,
    };

    return SKIP;
  });
};
