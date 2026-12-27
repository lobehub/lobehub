// Only match simple inline destinations. Leave nested parentheses, titles and reference links intact.
const image = /!\[([^[\]\n]*)\]\((https?:\/\/[^\s()]+)\)/g;
const link = /(?<!!)\[([^[\]\n]*)\]\((https?:\/\/[^\s()]+)\)/g;

/** Compact a single model window. Every continuation needs its own first copy of each URL. */
export const compactWebMarkdown = (text: string): string => {
  if (!text.includes('](http')) return text;

  const seenLinks = new Set<string>();
  const seenImages = new Set<string>();
  const repeatedImages = new Set<string>();
  for (const [, , url] of text.matchAll(image)) {
    if (seenImages.has(url)) repeatedImages.add(url);
    seenImages.add(url);
  }
  seenImages.clear();

  let fence: string | undefined;
  return text
    .split('\n')
    .map((line) => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = undefined;
        return line;
      }
      if (fence || line.includes('`') || /^(?: {4}|\t)/.test(line)) return line;

      return line
        .replaceAll(image, (raw, alt: string, url: string, index: number) => {
          if (!repeatedImages.has(url)) return raw;
          // Keep one standalone illustration, but only the labels of recurring badges.
          const decorative = !alt || line[index - 1] === '[' || seenImages.has(url);
          seenImages.add(url);
          return decorative ? alt : raw;
        })
        .replaceAll(link, (raw, label: string, url: string) => {
          if (seenLinks.has(url)) return label;
          seenLinks.add(url);
          return !label || label === url ? url : raw;
        });
    })
    .join('\n');
};
