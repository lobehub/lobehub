import { z } from 'zod';

import { ARTBOARD_FILE_LIMITS, isArtboardHtmlPath } from './artboardFiles';

/**
 * Screenshots of HTML boards live among the artboard's own files under this folder, so they are
 * served by the same token route as the pages. The leading dot keeps them out of `lh artboard
 * push`, which skips dotfiles, and out of its `--prune`.
 */
export const ARTBOARD_SNAPSHOT_DIR = '.snapshots/';

/** Capture scale: 3× device pixels per CSS pixel. */
export const ARTBOARD_SNAPSHOT_SCALE = 3;

/** WebP caps each side at 16383 px, so a full-page capture stops at this many CSS pixels. */
export const ARTBOARD_SNAPSHOT_MAX_CSS_HEIGHT = Math.floor(16_383 / ARTBOARD_SNAPSHOT_SCALE);

export const isArtboardSnapshotPath = (path: string) => path.startsWith(ARTBOARD_SNAPSHOT_DIR);

/** 64-bit FNV-1a as 16 hex digits: a short, stable name for a path, with no Node dependency. */
const pathHash = (text: string) => {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text))
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
};

const MAX_SNAPSHOT_NAME = 60;

/**
 * One screenshot per page and viewport, flat under `.snapshots/`: a hash of the page path, the
 * page's file name (cut short) to stay readable, then `<width>x<height>.webp`. Its length stays
 * bounded however deep or long the page path is. The viewport height counts too: `vh` units,
 * height media queries and fixed-bottom elements lay out differently at another height.
 */
export const artboardSnapshotPath = (sourcePath: string, width: number, height: number) => {
  const name = sourcePath.slice(sourcePath.lastIndexOf('/') + 1).slice(0, MAX_SNAPSHOT_NAME);
  return `${ARTBOARD_SNAPSHOT_DIR}${pathHash(sourcePath)}-${name}.${Math.round(width)}x${Math.round(height)}.webp`;
};

/** The key a snapshot is recorded under in the artboard metadata. */
export const artboardSnapshotKey = (sourcePath: string, width: number, height: number) =>
  `${sourcePath}#${Math.round(width)}x${Math.round(height)}`;

export const artboardSnapshotRecordSchema = z
  .object({
    /** Something on the page moves or reacts: media, looping animation, canvas, DOM scripts. */
    dynamic: z.boolean(),
    /** CSS pixel height of the image; a full-page capture can be taller than the viewport. */
    h: z.number().int().positive().max(ARTBOARD_SNAPSHOT_MAX_CSS_HEIGHT),
    /** The screenshot file, already written under ARTBOARD_SNAPSHOT_DIR. */
    path: z.string().min(1).max(ARTBOARD_FILE_LIMITS.maxPathLength),
    /** The HTML page it shows. */
    source: z
      .string()
      .min(1)
      .max(ARTBOARD_FILE_LIMITS.maxPathLength)
      .refine(isArtboardHtmlPath, 'source must be an .html page'),
    /** CSS pixel viewport height the page was laid out at (the board's rect height). */
    vh: z.number().int().positive().max(8192),
    /** CSS pixel width the page was laid out at (the board's rect width). */
    w: z.number().int().positive().max(4096),
  })
  .strict();

export type ArtboardSnapshotRecordInput = z.infer<typeof artboardSnapshotRecordSchema>;

export const artboardSnapshotRecordsSchema = z
  .array(artboardSnapshotRecordSchema)
  .min(1)
  .max(ARTBOARD_FILE_LIMITS.maxFiles);

/**
 * The artboard's file versions (path → ETag) read before the pages were loaded. A file written
 * between the capture and the record keeps its older version in the fingerprint, so the
 * screenshot shows as stale instead of fresh.
 */
export const artboardSnapshotVersionsSchema = z
  .record(z.string().min(1).max(ARTBOARD_FILE_LIMITS.maxPathLength), z.string().max(200))
  .refine((value) => Object.keys(value).length <= ARTBOARD_FILE_LIMITS.maxFiles, 'too many files');

/** What the server keeps per snapshot, in `artboards.metadata.snapshots`. */
export interface ArtboardSnapshotEntry {
  dynamic: boolean;
  /**
   * ETag of every file the screenshot depends on at capture time, the page itself included; an
   * empty string for a referenced file that did not exist yet, so its arrival also counts.
   */
  fingerprint: Record<string, string>;
  h: number;
  path: string;
  takenAt: string;
  /** Viewport height at capture; `h` is the image height, taller for a full-page capture. */
  vh: number;
  w: number;
}

/** A board's screenshot as the board views carry it. */
export interface ArtboardBoardSnapshot {
  h: number;
  /** Artboard file path; resolve it against fileBaseUrl like `source.path`. */
  path: string;
  /** The page or a file it loads changed after the capture: load the HTML instead. */
  stale: boolean;
  w: number;
}

const REF_ATTRIBUTE =
  /\s(?:src|href|poster|data-src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const SRCSET_ATTRIBUTE = /\ssrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi;
const CSS_IMPORT = /@import\s+(?:"([^"]*)"|'([^']*)')/gi;

const collect = (pattern: RegExp, text: string, into: string[]) => {
  for (const match of text.matchAll(pattern)) {
    const value = match[1] ?? match[2] ?? match[3];
    if (value) into.push(value);
  }
};

/** Resolve a reference found in `fromPath` to an artboard path, or undefined when it leaves. */
export const resolveArtboardRef = (fromPath: string, ref: string): string | undefined => {
  const trimmed = ref.trim();
  if (!trimmed || /^(?:[a-z][\d+.a-z-]*:|\/\/|#|\/)/i.test(trimmed)) return;
  const clean = trimmed.split(/[#?]/)[0];
  if (!clean) return;
  const base = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/') + 1) : '';
  const parts: string[] = [];
  for (const segment of `${base}${clean}`.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!parts.length) return;
      parts.pop();
    } else parts.push(decodeURIComponent(segment));
  }
  return parts.length ? parts.join('/') : undefined;
};

/** Same-artboard files an HTML page loads by relative reference: scripts, styles, images, fonts. */
export const extractArtboardHtmlRefs = (htmlPath: string, html: string): string[] => {
  const refs: string[] = [];
  collect(REF_ATTRIBUTE, html, refs);
  for (const match of html.matchAll(SRCSET_ATTRIBUTE))
    for (const candidate of (match[1] ?? match[2] ?? '').split(','))
      refs.push(candidate.trim().split(/\s+/)[0]);
  collect(CSS_URL, html, refs);
  collect(CSS_IMPORT, html, refs);
  return [
    ...new Set(refs.map((ref) => resolveArtboardRef(htmlPath, ref)).filter(Boolean)),
  ] as string[];
};

/** Same-artboard files a stylesheet loads: `url(...)` and `@import`. */
export const extractArtboardCssRefs = (cssPath: string, css: string): string[] => {
  const refs: string[] = [];
  collect(CSS_URL, css, refs);
  collect(CSS_IMPORT, css, refs);
  return [
    ...new Set(refs.map((ref) => resolveArtboardRef(cssPath, ref)).filter(Boolean)),
  ] as string[];
};

/** A snapshot is stale once any file it was taken from changed, appeared or disappeared. */
export const isArtboardSnapshotStale = (
  entry: Pick<ArtboardSnapshotEntry, 'fingerprint' | 'path'>,
  hashes: ReadonlyMap<string, string>,
) =>
  !hashes.has(entry.path) ||
  Object.entries(entry.fingerprint).some(([path, hash]) => (hashes.get(path) ?? '') !== hash);
