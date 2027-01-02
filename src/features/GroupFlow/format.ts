/** `1:08`, `1:02:05`. */
export const formatClock = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
};

/** `$0.021`, `$1.20`; `undefined` while nothing was spent. */
export const formatSpend = (usd?: number): string | undefined => {
  if (!usd || usd <= 0) return undefined;
  if (usd < 0.001) return '<$0.001';
  return `$${usd < 1 ? usd.toFixed(3) : usd.toFixed(2)}`;
};

/** Plain first line of a result, for one-line rows. */
export const firstLine = (markdown: string): string => {
  const line = markdown
    .split('\n')
    .map((item) =>
      item
        .replaceAll(/^[\s#>*-]+|\*\*|__|`/g, '')
        .replaceAll(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .trim(),
    )
    .find((item) => /[\p{L}\p{N}]/u.test(item));
  return line ?? '';
};

/** What went wrong, without the sentence that wraps it for the leader. */
export const readFailure = (content: string): string =>
  content.replace(/^Agent member did not complete \([^)]*\)(?::\s*|\.$)/, '').trim();
