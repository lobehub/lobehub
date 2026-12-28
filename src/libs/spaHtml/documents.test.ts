import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');

describe('SPA documents', () => {
  // Without the manifest a browser never offers to install the page (#19070). The sign-in page
  // leaves it out on purpose: the app is what gets installed, once the user is in.
  it.each(['index.html', 'index.mobile.html'])('%s links the web app manifest', (file) => {
    expect(readFileSync(path.join(root, file), 'utf8')).toContain(
      '<link rel="manifest" href="/manifest.webmanifest" />',
    );
  });
});
