/**
 * The project ref (slug or id) a workspace-relative path points into, so the
 * sidebar can mark that project while any of its sub-pages is open.
 */
export const resolveActiveProjectRef = (path: string): string | undefined => {
  const match = /^\/project\/([^/?#]+)/.exec(path);
  return match ? decodeURIComponent(match[1]) : undefined;
};
