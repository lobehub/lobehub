import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { validateSurface } from '@lobehub/a2ui/validate';

import {
  inlineFencesOf,
  parseInlineSurface,
} from '../../src/features/Conversation/Markdown/plugins/LobeA2ui/inlineSurface';

interface Case {
  id: string;
  kind: string;
}

const dir = process.argv[2];
if (!dir) throw new Error('usage: bun scripts/a2ui-inline-eval/analyze.ts <results dir>');

const cases: Case[] = JSON.parse(
  await readFile(path.join(import.meta.dirname, 'cases.json'), 'utf8'),
);
const kindOf = new Map(cases.map((item) => [item.id, item.kind]));
const RICH = new Set([
  'MapView',
  'PlaceList',
  'LocationCard',
  'RouteMap',
  'Form',
  'TextField',
  'Select',
  'ChipSelect',
  'Button',
  'FollowUp',
  'DataTable',
  'EntityCard',
  'Card',
]);
const ARTIFACT = /```html|<lobeArtifact|activateSkill|lobe-artifacts/;

interface Row {
  answers: number;
  artifactOnRouting: number;
  fences: number;
  kindDrawn: Record<string, string>;
  rich: number;
  routing: number;
  routingDrawn: number;
  text: number;
  textDrawn: number;
  valid: number;
  variants: Record<string, number>;
}

const rows = new Map<string, Row>();
const failures: string[] = [];

for (const name of (await readdir(dir))
  .filter((file) => file.endsWith('.md') && file.includes('__'))
  .sort()) {
  const [model, caseId] = name.replace(/\.md$/, '').split('__');
  const kind = kindOf.get(caseId!) ?? 'unknown';
  const row: Row = rows.get(model!) ?? {
    answers: 0,
    artifactOnRouting: 0,
    fences: 0,
    kindDrawn: {},
    rich: 0,
    routing: 0,
    routingDrawn: 0,
    text: 0,
    textDrawn: 0,
    valid: 0,
    variants: {},
  };
  rows.set(model!, row);

  const content = await readFile(path.join(dir, name), 'utf8');
  const fences = inlineFencesOf(content);
  row.answers++;
  row.fences += fences.length;
  if (kind === 'text') {
    row.text++;
    if (fences.length > 0) row.textDrawn++;
  }
  if (kind === 'routing') {
    row.routing++;
    if (fences.length > 0 && !ARTIFACT.test(content)) row.routingDrawn++;
    if (ARTIFACT.test(content)) row.artifactOnRouting++;
  }

  const components = new Set<string>();
  for (const [index, fence] of fences.entries()) {
    row.variants[fence.variant] = (row.variants[fence.variant] ?? 0) + 1;
    const operations = parseInlineSurface(fence.body, {
      lenient: true,
      surfaceId: `inline_eval_${index}`,
    });
    const result = operations
      ? validateSurface(operations)
      : { errors: ['not JSON'], ok: false as const };
    if (result.ok) row.valid++;
    else failures.push(`${name}#${index}: ${result.errors.join('; ').slice(0, 160)}`);
    for (const operation of operations ?? []) {
      const list = (operation as any).updateComponents?.components ?? [];
      for (const component of list) components.add(component.component);
    }
  }
  if ([...components].some((component) => RICH.has(component))) row.rich++;
  if (['place', 'form', 'card', 'floor'].includes(kind))
    row.kindDrawn[`${caseId}`] =
      fences.map((fence) => fence.variant).join('+') +
        (components.size ? ` [${[...components].filter((c) => RICH.has(c)).join(',')}]` : '') ||
      '-';
}

const pct = (part: number, whole: number) =>
  whole === 0 ? '-' : `${Math.round((part / whole) * 100)}%`;

console.log(
  '| model | answers | fences | valid | text drawn | routing → a2ui | routing → artifact | answers with rich components | variants |',
);
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const [model, row] of rows)
  console.log(
    `| ${model} | ${row.answers} | ${row.fences} | ${pct(row.valid, row.fences)} (${row.valid}/${row.fences}) | ${row.textDrawn}/${row.text} | ${row.routingDrawn}/${row.routing} | ${row.artifactOnRouting}/${row.routing} | ${row.rich} | ${Object.entries(
      row.variants,
    )
      .map(([key, count]) => `${key} ${count}`)
      .join(', ')} |`,
  );

console.log('\n### place / form / card / floor cases');
for (const [model, row] of rows)
  for (const [caseId, drawn] of Object.entries(row.kindDrawn))
    console.log(`- ${model} · ${caseId}: ${drawn}`);

if (failures.length > 0) {
  console.log('\n### invalid blocks');
  for (const failure of failures) console.log(`- ${failure}`);
}
