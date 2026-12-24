import fs from 'node:fs';
import path from 'node:path';

/** Pictures PowerPoint files can hold; the server refuses others. */
const PICTURE = /\.(?:gif|jpe?g|png|webp)$/i;

const IMG_TAG = /<img\b(?:[^"'>]|"[^"]*"|'[^']*')*>/gi;
/** One attribute after another, so that a `src=` inside of a value is none. */
const ATTRIBUTE = /(\s)([^\s"'/=>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const CSS_PICTURE = /\burl\(\s*(["']?)(.*?)\1\s*\)/gi;
/** What a slide takes as it is (a file id, a reference inside the page) or refuses itself. */
const NOT_LOCAL = /^(?:file_[\w-]+$|#|\/\/|[a-z][a-z\d+.-]+:|\{\{)/i;

/** Uploads one local picture and answers with its file id. */
export type UploadPicture = (filePath: string) => Promise<string>;

const localPath = (reference: string, folder: string) => {
  let decoded = reference;
  try {
    decoded = decodeURIComponent(reference);
  } catch {
    // A name with a bare % in it is not encoded.
  }
  const file = [reference, decoded]
    .map((name) => path.resolve(folder, name))
    .find((name) => fs.existsSync(name) && fs.statSync(name).isFile());
  if (!file) throw new Error(`Picture not found: ${path.resolve(folder, decoded)}`);
  if (!PICTURE.test(file)) {
    throw new Error(`Not a picture a slide can hold (PNG, JPEG, GIF or WebP): ${file}`);
  }
  return file;
};

/** The text with every picture it names replaced by what `change` makes of it. */
const mapPictures = (text: string, change: (reference: string) => string | undefined) =>
  text
    .replaceAll(IMG_TAG, (tag) =>
      tag.replaceAll(ATTRIBUTE, (match, space, name, double, single, bare) => {
        const id = name.toLowerCase() === 'src' && change(double ?? single ?? bare ?? '');
        return id ? `${space}${name}="${id}"` : match;
      }),
    )
    .replaceAll(CSS_PICTURE, (match, _quote, reference) => {
      const id = change(reference);
      return id ? `url(${id})` : match;
    });

/** Slide HTML or CSS with its local pictures uploaded and named by file id. */
export const uploadPictures = async (
  text: string,
  folder: string,
  upload: UploadPicture,
): Promise<string> => {
  const files = new Map<string, string>();
  mapPictures(text, (reference) => {
    if (reference && !NOT_LOCAL.test(reference)) files.set(reference, localPath(reference, folder));
    return undefined;
  });
  const ids = new Map<string, string>();
  for (const [reference, file] of files) ids.set(reference, await upload(file));
  return ids.size === 0 ? text : mapPictures(text, (reference) => ids.get(reference));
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

const MARKUP_FIELDS = new Set(['css', 'html']);
/** Fields whose values are HTML by name. */
const MARKUP_MAPS = new Set(['components', 'slots']);

/** The same for every HTML and CSS field of a deck or an edit list read from JSON. */
export const uploadPicturesIn = async <T>(
  value: T,
  folder: string,
  upload: UploadPicture,
  isMarkup = false,
): Promise<T> => {
  if (typeof value === 'string') {
    return (isMarkup ? await uploadPictures(value, folder, upload) : value) as T;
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
        named.push([name, await uploadPicturesIn(html, folder, upload, true)]);
      }
      entries.push([key, Object.fromEntries(named)]);
    } else {
      entries.push([key, await uploadPicturesIn(item, folder, upload, MARKUP_FIELDS.has(key))]);
    }
  }
  return Object.fromEntries(entries) as T;
};

const STYLESHEET = /<link\b[^>]*>/gi;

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
  for (const link of html.matchAll(STYLESHEET)) {
    const [tag] = link;
    const href = /\bhref\s*=\s*(["'])(.*?)\1/i.exec(tag)?.[2];
    if (!/\brel\s*=\s*["']?stylesheet/i.test(tag) || !href || NOT_LOCAL.test(href)) continue;
    const sheet = path.resolve(folder, href);
    const css = await fs.promises.readFile(sheet, 'utf8').catch(() => {
      throw new Error(`Stylesheet not found: ${sheet}`);
    });
    page += `${html.slice(end, link.index)}<style>${await uploadPictures(css, path.dirname(sheet), upload)}</style>`;
    end = link.index + tag.length;
  }
  return uploadPictures(page + html.slice(end), folder, upload);
};
