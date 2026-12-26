const KB = 1024;
const MB = KB * KB;

/**
 * "512 KB", "3.5 KB", "5.3 MB": kilobytes whole from 10 KB and to one decimal
 * below it, megabytes to one decimal (1 KB = 1024 bytes).
 */
export const formatDocumentBytes = (bytes: number, locale?: string) => {
  if (bytes < KB) return `${new Intl.NumberFormat(locale).format(bytes)} B`;
  if (bytes < MB) {
    const kb = bytes / KB;
    const maximumFractionDigits = kb < 10 ? 1 : 0;
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits }).format(kb)} KB`;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / MB)} MB`;
};
