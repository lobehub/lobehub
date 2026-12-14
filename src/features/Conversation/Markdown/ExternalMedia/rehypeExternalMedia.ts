import { SKIP, visit } from 'unist-util-visit';

import { parseSrcSet } from './isTrustedMediaUrl';

export const EXTERNAL_MEDIA_TAG = 'external-media';

export type ExternalMediaKind = 'image' | 'video';

export interface ExternalMediaProperties {
  alt?: string;
  height?: string;
  kind: ExternalMediaKind;
  poster?: string;
  src?: string;
  title?: string;
  width?: string;
}

export interface RehypeExternalMediaOptions {
  isTrusted: (src: string) => boolean;
}

const MEDIA_KINDS: Record<string, ExternalMediaKind> = {
  img: 'image',
  video: 'video',
};

/** Tags that make the browser fetch an address as soon as they are on the page. */
const FETCHING_TAGS = new Set(['img', 'video', 'source', 'track']);

const toText = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;

/** Every address a media element (and its `<source>` / `<track>` children) would fetch. */
const collectAddresses = (node: any): string[] => {
  const addresses: string[] = [];

  visit(node, 'element', (child: any) => {
    if (!FETCHING_TAGS.has(child.tagName)) return;

    const { poster, src, srcSet } = child.properties || {};
    for (const value of [src, poster]) {
      const text = toText(value);
      if (text) addresses.push(text);
    }
    addresses.push(...parseSrcSet(srcSet));
  });

  return addresses;
};

/** The address a `<video>` plays: its own `src`, else its first `<source>`. */
const firstSource = (node: any) => {
  const own = toText(node.properties?.src);
  if (own) return own;

  const source = node.children?.find(
    (child: any) => child.type === 'element' && child.tagName === 'source',
  );

  return toText(source?.properties?.src);
};

/**
 * Replaces images and videos that point outside the trusted addresses with an
 * `<external-media>` placeholder, so the browser makes no request until the reader loads them.
 */
export const rehypeExternalMedia =
  ({ isTrusted }: RehypeExternalMediaOptions) =>
  (tree: any) => {
    visit(tree, 'element', (node: any, index: number | undefined, parent: any) => {
      const kind = MEDIA_KINDS[node.tagName];
      if (!kind || index === undefined || !parent) return;

      if (collectAddresses(node).every((address) => isTrusted(address))) return SKIP;

      const { alt, height, poster, title, width } = node.properties || {};
      const properties: ExternalMediaProperties = {
        alt: toText(alt),
        height: toText(height),
        kind,
        poster: toText(poster),
        src: kind === 'video' ? firstSource(node) : toText(node.properties?.src),
        title: toText(title),
        width: toText(width),
      };

      parent.children[index] = {
        children: [],
        properties: Object.fromEntries(
          Object.entries(properties).filter(([, value]) => value !== undefined),
        ),
        tagName: EXTERNAL_MEDIA_TAG,
        type: 'element',
      };

      return SKIP;
    });
  };
