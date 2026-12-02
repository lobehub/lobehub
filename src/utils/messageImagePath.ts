const rasterFile = /\.(?:avif|gif|jpe?g|png|webp)$/i;
const appResource =
  /^\/(?:_next|api|webapi|f|resource|static|assets|app-icons|avatars|og|screenshots)(?:\/|$)/;

/** Preserve app resources and network URLs; the server authorizes filesystem destinations. */
export const messageImagePath = (src: string): string | undefined => {
  if (!src || src.length > 4096 || !rasterFile.test(src)) return;
  const fileUrl = /^file:\/\//i.test(src);
  let path: string;
  try {
    if (fileUrl) {
      const url = new URL(src);
      if (url.hostname || url.search || url.hash) return;
      path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, '$1');
    } else {
      path = decodeURIComponent(src);
    }
  } catch {
    return;
  }

  if (path.startsWith('//') || path.startsWith('\\\\') || /[?#]/.test(path)) return;
  if ([...path].some((char) => char.charCodeAt(0) < 32)) return;
  if (/^[a-z]:[\\/]/i.test(path)) return path;
  if (/^[a-z][a-z\d+.-]*:/i.test(path)) return;
  if (!fileUrl && (appResource.test(path) || path === '/apple-touch-icon.png')) return;
  return path;
};
