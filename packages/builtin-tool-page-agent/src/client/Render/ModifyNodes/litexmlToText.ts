const ENTITIES: Record<string, string> = {
  '&#39;': "'",
  '&amp;': '&',
  '&apos;': "'",
  '&gt;': '>',
  '&lt;': '<',
  '&quot;': '"',
};

/** The words in an editor fragment, for showing an edit in one line. */
export const litexmlToText = (litexml: string) =>
  litexml
    .replaceAll(/<[^>]*>/g, ' ')
    .replaceAll(/&(?:#39|amp|apos|gt|lt|quot);/g, (entity) => ENTITIES[entity])
    .replaceAll(/\s+/g, ' ')
    .trim();
