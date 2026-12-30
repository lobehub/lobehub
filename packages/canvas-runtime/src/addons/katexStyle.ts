const FONT_FACE = /@font-face\{[^}]*\}/g;
const WOFF2 = /url\(fonts\/([\w-]+)\.woff2\) format\("woff2"\)/;

export const katexStyleSheet = (css: string, fonts: Record<string, string>) =>
  css.replaceAll(FONT_FACE, (face) => {
    const name = WOFF2.exec(face)?.[1];
    const data = name ? fonts[name] : undefined;
    if (!data) return '';
    return face.replace(/src:[^;}]*/, `src:url(${data}) format("woff2")`);
  });
