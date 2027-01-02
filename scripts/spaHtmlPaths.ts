import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * There is no fallback: the page names hashed files, so a template from any other
 * build points at files this deployment does not have and phones get a blank page.
 */
export const requireMobileHtmlPath = (root: string) => {
  const candidates = ['dist/mobile/index.mobile.html', 'dist/mobile/index.html'];
  const resolved = candidates.map((file) => path.resolve(root, file)).find(existsSync);
  if (resolved) return resolved;

  throw new Error(
    `Mobile SPA build is required: missing ${candidates.join(' and ')}. Run build:spa:mobile first.`,
  );
};

export const resolveWorkbenchHtmlPath = (root: string) => {
  const preferred = path.resolve(root, 'dist/workbench/index.workbench.html');
  if (existsSync(preferred)) return preferred;

  const fallback = path.resolve(root, 'dist/workbench/index.html');
  if (existsSync(fallback)) return fallback;

  return undefined;
};

export const requireWorkbenchHtmlPath = (root: string) => {
  const resolved = resolveWorkbenchHtmlPath(root);
  if (resolved) return resolved;

  throw new Error(
    'Workbench SPA build is required: missing dist/workbench/index.workbench.html and dist/workbench/index.html',
  );
};

export const resolveShareHtmlPath = (root: string) => {
  const preferred = path.resolve(root, 'dist/share/index.share.html');
  if (existsSync(preferred)) return preferred;

  const fallback = path.resolve(root, 'dist/share/index.html');
  if (existsSync(fallback)) return fallback;

  return undefined;
};

export const requireShareHtmlPath = (root: string) => {
  const resolved = resolveShareHtmlPath(root);
  if (resolved) return resolved;

  throw new Error(
    'Share SPA build is required: missing dist/share/index.share.html and dist/share/index.html',
  );
};
