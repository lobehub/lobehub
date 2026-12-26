import fs from 'node:fs';
import path from 'node:path';

/** Pictures PowerPoint files can hold; the server refuses others. */
const PICTURE = /\.(?:gif|jpe?g|png|webp)$/i;

/** A comment, which is left alone, a stylesheet of the page, or any tag. */
const PARTS =
  /<!--.*?-->|(<style\b[^>]*>)(.*?)(<\/style\s*>)|<([a-z][^\s/>]*)(?:[^"'>]|"[^"]*"|'[^']*')*>/gis;
/** One attribute after another, so that a `src=` inside of a value is none. */
const ATTRIBUTE = /(\s)([^\s"'/=>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
/** A comment or a text, which are left alone, or a picture. */
const CSS_PICTURE =
  /\/\*.*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\burl\(\s*(["']?)(.*?)\1\s*\)/gis;
/** What a slide takes as it is (a file id, a reference inside the page) or refuses itself. */
const NOT_LOCAL = /^(?:file_[\w-]+$|#|\/\/|[a-z][a-z\d+.-]+:|\{\{)/i;

const ENTITIES: Record<string, string> = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' };

/** What an attribute says, with the characters HTML has to spell out in it. */
const decodeAttribute = (value: string) =>
  value.replaceAll(
    /&(?:#(\d{1,6})|#x([\da-f]{1,5})|(amp|apos|gt|lt|quot));/gi,
    (_, dec, hex, name) =>
      name
        ? ENTITIES[name.toLowerCase()]
        : String.fromCodePoint(dec ? Number(dec) : Number.parseInt(hex, 16)),
  );

const encodeAttribute = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/** Uploads one local picture and answers with its file id. */
export type UploadPicture = (filePath: string) => Promise<string>;

const decodePath = (reference: string) => {
  try {
    return decodeURIComponent(reference);
  } catch {
    // A name with a bare % in it is not encoded.
    return reference;
  }
};

/**
 * The file a page means by a reference: as it is written, or as a browser reads it, percent-encoded
 * and with a ?query or #fragment after the name (logo.png?v=1).
 */
const findFile = (reference: string, folder: string): string | undefined => {
  const name = reference.replace(/[#?].*$/s, '');
  return [reference, decodePath(reference), name, decodePath(name)]
    .map((candidate) => path.resolve(folder, candidate))
    .find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
};

const localPath = (reference: string, folder: string) => {
  const file = findFile(reference, folder);
  if (!file) throw new Error(`Picture not found: ${path.resolve(folder, decodePath(reference))}`);
  if (!PICTURE.test(file)) {
    throw new Error(`Not a picture a slide can hold (PNG, JPEG, GIF or WebP): ${file}`);
  }
  return file;
};

type Markup = 'css' | 'html';
type ChangePicture = (reference: string) => string | undefined;

const mapCss = (css: string, change: ChangePicture) =>
  css.replaceAll(CSS_PICTURE, (match, _quote, reference) => {
    const id = reference && change(reference);
    return id ? `url(${id})` : match;
  });

/**
 * The text with every picture it names replaced by what `change` makes of it. In HTML that is an
 * <img>, a style attribute or a <style>: the words of a slide may speak of url(…) themselves.
 */
const mapPictures = (text: string, markup: Markup, change: ChangePicture) =>
  markup === 'css'
    ? mapCss(text, change)
    : text.replaceAll(PARTS, (tag, open, css, close, tagName) => {
        if (open) return `${open}${mapCss(css, change)}${close}`;
        if (!tagName) return tag;
        return tag.replaceAll(ATTRIBUTE, (match, space, name, double, single, bare) => {
          const value = decodeAttribute(double ?? single ?? bare ?? '');
          if (name.toLowerCase() === 'style') {
            const style = mapCss(value, change);
            return style === value ? match : `${space}${name}="${encodeAttribute(style)}"`;
          }
          const isPicture = tagName.toLowerCase() === 'img' && name.toLowerCase() === 'src';
          const id = isPicture && change(value);
          return id ? `${space}${name}="${id}"` : match;
        });
      });

/** Slide HTML or CSS with its local pictures uploaded and named by file id. */
export const uploadPictures = async (
  text: string,
  folder: string,
  upload: UploadPicture,
  markup: Markup = 'html',
): Promise<string> => {
  const files = new Map<string, string>();
  mapPictures(text, markup, (reference) => {
    if (reference && !NOT_LOCAL.test(reference)) files.set(reference, localPath(reference, folder));
    return undefined;
  });
  const ids = new Map<string, string>();
  for (const [reference, file] of files) ids.set(reference, await upload(file));
  return ids.size === 0 ? text : mapPictures(text, markup, (reference) => ids.get(reference));
};

/**
 * Prepares everything a command sends, first without uploading: a wrong path, whichever file or
 * field it is in, leaves nothing behind.
 */
export const withPictures = async <T>(
  upload: UploadPicture,
  prepare: (upload: UploadPicture) => Promise<T>,
): Promise<T> => {
  await prepare(async () => 'file_checked');
  const ids = new Map<string, string>();
  return prepare(async (file) => {
    const id = ids.get(file) ?? (await upload(file));
    ids.set(file, id);
    return id;
  });
};

const isMarkupField = (name: string): name is Markup => name === 'css' || name === 'html';
/** Fields whose values are HTML by name. */
const MARKUP_MAPS = new Set(['components', 'slots']);

/** The same for every HTML and CSS field of a deck or an edit list read from JSON. */
export const uploadPicturesIn = async <T>(
  value: T,
  folder: string,
  upload: UploadPicture,
  markup?: Markup,
): Promise<T> => {
  if (typeof value === 'string') {
    return (markup ? await uploadPictures(value, folder, upload, markup) : value) as T;
  }
  if (Array.isArray(value)) {
    const items = [];
    for (const item of value) items.push(await uploadPicturesIn(item, folder, upload));
    return items as T;
  }
  if (!value || typeof value !== 'object') return value;
  const entries: [string, unknown][] = [];
  for (const [key, item] of Object.entries(value)) {
    if (MARKUP_MAPS.has(key) && item && typeof item === 'object') {
      const named: [string, unknown][] = [];
      for (const [name, html] of Object.entries(item)) {
        named.push([name, await uploadPicturesIn(html, folder, upload, 'html')]);
      }
      entries.push([key, Object.fromEntries(named)]);
    } else {
      const field = isMarkupField(key) ? key : undefined;
      entries.push([key, await uploadPicturesIn(item, folder, upload, field)]);
    }
  }
  return Object.fromEntries(entries) as T;
};

const LINKS = /<!--.*?-->|<link\b(?:[^"'>]|"[^"]*"|'[^']*')*>/gis;

const attributeOf = (tag: string, wanted: string): string | undefined => {
  for (const [, , name, double, single, bare] of tag.matchAll(ATTRIBUTE)) {
    if (name.toLowerCase() === wanted) return decodeAttribute(double ?? single ?? bare ?? '');
  }
  return undefined;
};

/**
 * A page of the deck from an HTML file, with the local stylesheets it links to written into it: a
 * page that shows in a browser is a page that can be sent.
 */
export const readPage = async (filePath: string, upload: UploadPicture): Promise<string> => {
  const file = path.resolve(filePath);
  const folder = path.dirname(file);
  const html = await fs.promises.readFile(file, 'utf8');

  let page = '';
  let end = 0;
  for (const link of html.matchAll(LINKS)) {
    const [tag] = link;
    if (tag.startsWith('<!--')) continue;
    const href = attributeOf(tag, 'href');
    const isStylesheet = /\bstylesheet\b/i.test(attributeOf(tag, 'rel') ?? '');
    // Slides know no media queries: rules for print or some widths only would hold for all of them.
    const isLimited = !/^\s*(?:all|screen)?\s*$/i.test(attributeOf(tag, 'media') ?? '');
    if (!isStylesheet || isLimited || !href || NOT_LOCAL.test(href)) continue;
    const sheet = findFile(href, folder);
    if (!sheet) throw new Error(`Stylesheet not found: ${path.resolve(folder, decodePath(href))}`);
    const css = await fs.promises.readFile(sheet, 'utf8');
    page += `${html.slice(end, link.index)}<style>${await uploadPictures(css, path.dirname(sheet), upload, 'css')}</style>`;
    end = link.index + tag.length;
  }
  return uploadPictures(page + html.slice(end), folder, upload);
};
