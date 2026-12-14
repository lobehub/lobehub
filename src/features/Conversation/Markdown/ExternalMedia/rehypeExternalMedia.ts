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
  picture: 'image',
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

const findChild = (node: any, tagName: string) =>
  node.children?.find((child: any) => child.type === 'element' && child.tagName === tagName);

/** The address an `<img>` shows: its `src`, else its first `srcset` candidate. */
const imageSource = (node: any) =>
  toText(node?.properties?.src) ?? parseSrcSet(node?.properties?.srcSet)[0];

/** The address a `<video>` plays: its own `src`, else its first `<source>`. */
const videoSource = (node: any) =>
  toText(node.properties?.src) ?? toText(findChild(node, 'source')?.properties?.src);

/** What the placeholder needs to show the media once the reader loads it. */
const toProperties = (node: any, kind: ExternalMediaKind): ExternalMediaProperties => {
  // A `<picture>` shows its `<img>`; the `<source>` candidates are only alternatives to it.
  const media = node.tagName === 'picture' ? (findChild(node, 'img') ?? node) : node;
  const { alt, height, poster, title, width } = media.properties || {};

  return {
    alt: toText(alt),
    height: toText(height),
    kind,
    poster: toText(poster),
    src: kind === 'video' ? videoSource(media) : imageSource(media),
    title: toText(title),
    width: toText(width),
  };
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

      const properties = toProperties(node, kind);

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
