/**
 * Full-width Chinese forms of the punctuation that Latin fonts also carry:
 * “ ” ‘ ’ — … ·. The interface fonts list a Latin face first, so these
 * characters would otherwise come out Western (a baseline ellipsis, a dash in
 * two pieces) inside Chinese text, and HarmonyOS Sans SC draws them the Western
 * way too. Prepended only on Chinese pages, and limited to these code points by
 * `unicode-range`, so Latin text and digits keep the interface fonts.
 *
 * Glyphs: a subset of Noto Sans SC (SIL Open Font License 1.1, © 2014–2021
 * Adobe, Google), from
 * https://fonts.googleapis.com/css2?family=Noto+Sans+SC&text=%C2%B7%E2%80%94%E2%80%98%E2%80%99%E2%80%9C%E2%80%9D%E2%80%A6
 */
export const PUNCTUATION_FONT_FAMILY = 'LobeHub CJK Punctuation';

const UNICODE_RANGE = 'U+00B7, U+2014, U+2018-2019, U+201C-201D, U+2026';

const WOFF2 =
  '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';

let registered = false;

/** Adds the punctuation face to the document once; later calls do nothing. */
export const registerPunctuationFont = () => {
  if (registered || typeof document === 'undefined' || typeof FontFace === 'undefined') return;
  registered = true;

  const face = new FontFace(
    PUNCTUATION_FONT_FAMILY,
    `url(data:font/woff2;base64,${WOFF2}) format('woff2')`,
    { display: 'swap', unicodeRange: UNICODE_RANGE, weight: '100 900' },
  );
  document.fonts.add(face);
  face.load().catch(() => {
    // The face is a fallback in front of the stack: if it fails, the stack behind it renders.
  });
};
