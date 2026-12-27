/** Whether a library card matches what was typed: every word is in its name or description. */
export const matchLibrary = (query: string, ...fields: (string | null | undefined)[]): boolean => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = fields.filter(Boolean).join('\n').toLowerCase();

  return words.every((word) => text.includes(word));
};
