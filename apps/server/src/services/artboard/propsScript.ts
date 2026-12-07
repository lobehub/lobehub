import type { ArtboardBoardProps } from '@lobechat/types';

/** JSON that is safe inside an inline `<script>`: nothing in it can close the element. */
export const scriptSafeJson = (value: unknown) =>
  JSON.stringify(value)
    .replaceAll('<', String.raw`\u003c`)
    .replaceAll('\u2028', String.raw`\u2028`)
    .replaceAll('\u2029', String.raw`\u2029`);

/**
 * `light` / `dark`: the app's theme where the board is shown in the app. `system`: a published
 * site, which has no app theme, follows the visitor's system preference and its changes.
 */
export type ArtboardPageAppearance = 'dark' | 'light' | 'system';

const appearanceScript = (appearance: ArtboardPageAppearance | undefined) => {
  if (!appearance) return '';
  if (appearance !== 'system')
    return `document.documentElement.setAttribute('data-appearance','${appearance}');`;
  return [
    "var q=matchMedia('(prefers-color-scheme: dark)');",
    "var s=function(){document.documentElement.setAttribute('data-appearance',q.matches?'dark':'light')};",
    "s();q.addEventListener('change',s);",
  ].join('');
};

const OPENERS = [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /<!doctype\b[^>]*>/i];

/**
 * Put the board's props (and theme) in front of everything the page runs. The script goes
 * right after `<head>`, else `<html>`, else the doctype, so a page without a doctype is not
 * pushed into quirks mode and its own scripts always see `window.artboardProps`.
 */
export const injectArtboardProps = (
  html: string,
  { appearance, props }: { appearance?: ArtboardPageAppearance; props: ArtboardBoardProps | null },
) => {
  const script = `<script>window.artboardProps=${scriptSafeJson(props ?? {})};${appearanceScript(appearance)}</script>`;
  for (const opener of OPENERS) {
    const match = opener.exec(html);
    if (match) {
      const end = match.index + match[0].length;
      return html.slice(0, end) + script + html.slice(end);
    }
  }
  const bom = html.startsWith('\uFEFF') ? 1 : 0;
  return html.slice(0, bom) + script + html.slice(bom);
};
