#!/usr/bin/env node
/**
 * Some numbers and lists are answered by a tRPC procedure and by the API service in Go
 * (`go/pkg/api`), and the user chooses in Labs which one is asked. Both have to answer the same.
 * This fails when a pull request changes only one of them, whichever it is, and PR_BODY gives no
 * reason. It only looks at the names of the files.
 *
 * Usage: node .github/scripts/go-api-changes.mjs
 * Reads the same as go-engine-changes.mjs.
 *
 * Node builtins only: runs before dependencies are installed.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { changedFiles, isCode, isIn, isSkipped, readReason } from './go-engine-changes.mjs';

const { GO_API_FIELD } = createRequire(import.meta.url)('./pr-admission-check.cjs');

/**
 * What answers the same, in both languages. One entry for each service of `proto/lobehub/api` that
 * tRPC answers too, and one for who sent a request; the skill has the same places by method, in
 * `.agents/skills/go-api/references/map.md`.
 */
export const PAIRS = [
  {
    go: ['go/pkg/api/identity/', 'go/pkg/api/store/queries/identity.sql'],
    name: 'Who sent a request',
    typescript: ['packages/trpc/src/lambda/context.ts', 'src/libs/oidc-provider/access-control.ts'],
  },
  {
    go: ['go/pkg/api/stats/', 'go/pkg/api/store/queries/stats.sql'],
    name: 'StatsService',
    typescript: [
      'packages/database/src/models/message/scope.ts',
      'packages/database/src/models/message/stats.ts',
      'packages/database/src/utils/copiedTranscript.ts',
      'packages/database/src/utils/genWhere.ts',
      'packages/database/src/utils/shareVisitor.ts',
      'packages/database/src/utils/softDelete.ts',
      'packages/database/src/utils/workspace.ts',
    ],
  },
];

/** The pairs of which one side alone changed, unless the description says why. */
export const findOneSided = (files, body, pairs = PAIRS) => {
  if (readReason(body, GO_API_FIELD)) return [];
  const code = files.filter(isCode);
  return pairs.flatMap(({ go, name, typescript }) => {
    const inGo = code.filter(isIn(go));
    const inTypeScript = code.filter(isIn(typescript));
    if (inGo.length > 0 === inTypeScript.length > 0) return [];
    return inGo.length > 0
      ? [{ changed: inGo, missing: 'TypeScript', name, places: typescript }]
      : [{ changed: inTypeScript, missing: 'Go', name, places: go }];
  });
};

const main = () => {
  const { PR_AUTHOR, PR_AUTHOR_TYPE, PR_BODY, PR_BRANCH, PR_TITLE } = process.env;
  const pr = {
    author: PR_AUTHOR,
    authorType: PR_AUTHOR_TYPE,
    branch: PR_BRANCH,
    title: PR_TITLE,
  };
  if (isSkipped(pr)) return console.log('Not checked: a release, a sync or a bot.');
  const oneSided = findOneSided(changedFiles(), PR_BODY);
  if (oneSided.length === 0)
    return console.log('Go and TypeScript changed together, or not at all.');
  for (const { changed, missing, name, places } of oneSided) {
    console.log(
      `::error title=Go API::${name} is decided in Go and in TypeScript, and ${missing} did not change. ` +
        'Make the same change there, or add a line "- Go API: <why it needs none>" to the description of the pull request.',
    );
    for (const file of changed) console.log(`  changed: ${file}`);
    for (const place of places) console.log(`  its counterpart: ${place}`);
  }
  process.exitCode = 1;
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
