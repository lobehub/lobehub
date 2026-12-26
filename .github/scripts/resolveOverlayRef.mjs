#!/usr/bin/env node

const body = process.env.PR_BODY ?? '';
const marker = /<!--\s*overlay-ref:\s*([A-Za-z0-9][A-Za-z0-9._/-]*)\s*-->/g;
const matches = [...body.matchAll(marker)];

if (matches.length > 1) {
  throw new Error('Pull request body contains more than one overlay-ref marker');
}

process.stdout.write(matches[0]?.[1] ?? '');
