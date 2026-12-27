/** How much of a page the language is read from; the start decides. */
const SAMPLE_LENGTH = 2000;

const HAN = /\p{Script=Han}/gu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const HANGUL = /\p{Script=Hangul}/gu;
const LATIN = /[A-Za-z]/g;

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

const isCjkLocale = (locale: string) => /^(?:zh|ja|ko)(?:-|$)/i.test(locale);

/**
 * The language a page is written in, for its fonts and line breaking, which
 * must follow the text rather than the reader's interface: one Chinese page
 * reads the same for every member. `undefined` when the page has no letters to
 * judge by, so the interface language stays.
 *
 * One Han character carries about as much as an English word of four or five
 * letters, so a page is Chinese once its Han characters outnumber a quarter of
 * its Latin letters. A Chinese page keeps the reader's Chinese variant (zh-TW
 * fonts for a zh-TW reader); a Latin page keeps the reader's locale unless that
 * is a CJK one.
 */
export const detectContentLang = (text: string, uiLocale: string): string | undefined => {
  const sample = text.slice(0, SAMPLE_LENGTH);
  const han = count(sample, HAN);
  const kana = count(sample, KANA);
  const hangul = count(sample, HANGUL);
  const latin = count(sample, LATIN);
  const cjk = han + kana + hangul;

  if (cjk === 0 && latin === 0) return undefined;

  if (cjk > 0 && cjk * 4 >= latin) {
    if (hangul * 2 >= cjk) return 'ko';
    if (kana * 20 >= cjk * 3) return 'ja';
    return /^zh(?:-|$)/i.test(uiLocale) ? uiLocale : 'zh-CN';
  }

  return isCjkLocale(uiLocale) ? 'en' : uiLocale;
};
