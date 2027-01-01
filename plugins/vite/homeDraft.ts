import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import metadata from '../../packages/locales/src/default/metadata';
import { RESERVED_ROOT_SEGMENTS } from '../../src/features/Workspace/rootSegments';

const template = readFileSync(fileURLToPath(new URL('./homeDraft.html', import.meta.url)), 'utf8');

// Both Web hosts share this fragment. Only a host with workspace routes should
// treat a bare slug as Home. Never require the previous-workspace cookie.
export const addHomeDraft = (html: string, workspaceHome = false) => {
  if (!html.includes('<!--HOME_DRAFT-->')) return html;
  // Vite puts entry CSS in the head. A pending stylesheet there blocks both
  // first paint and the inline input script. Start downloading it at the same
  // point, then apply it after the self-contained initial UI, before app JS.
  // Standalone Vite and static previews do not have server-resolved copy.
  const fallback = Object.fromEntries(
    Object.entries(metadata)
      .filter(([key]) => key.startsWith('homeDraft.'))
      .map(([key, value]) => [key.slice('homeDraft.'.length), value]),
  );
  const styles: string[] = [];
  const page = html.replaceAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/gi, (tag) => {
    styles.push(tag);
    return tag.replace('rel="stylesheet"', 'rel="preload" as="style"');
  });
  return page.replace(
    '<!--HOME_DRAFT-->',
    () =>
      template
        .replace('__HOME_COPY__', () => JSON.stringify(fallback).replaceAll('<', '\\u003c'))
        .replace('__WORKSPACE_HOME__', String(workspaceHome))
        .replace(
          '__RESERVED_ROOTS__',
          [
            ...RESERVED_ROOT_SEGMENTS,
            'signin',
            'signup',
            'auth-error',
            'reset-password',
            'verify-email',
            'market-auth-callback',
          ].join(','),
        ) + styles.join('\n'),
  );
};
