/**
 * Records which time zones Intl takes, for agent/js.
 *
 *   unzip -Z1 "$(go env GOROOT)/lib/time/zoneinfo.zip" | node loop/scripts/record-zones.mts
 *
 * Writes agent/js/zones.txt, with the name that Go has for each, and the offsets
 * for the test. A name of ICU that Go does not have stands before the one it
 * means.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const resolve = (timeZone: string) => {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};
const names = readFileSync(0, 'utf8').split('\n').filter((name) => name && !name.endsWith('/'));
const lines = names.filter((name) => resolve(name));
const known = new Set(lines);
const letters = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
const aliases = letters.flatMap((a) => letters.flatMap((b) => letters.map((c) => a + b + c)));
for (const alias of [...aliases, 'US/Pacific-New']) {
  const meant = known.has(alias) ? undefined : resolve(alias);
  if (!meant) continue;
  if (!known.has(meant)) throw new Error(`Go has no ${meant}`);
  lines.push(`${alias} ${meant}`);
}
const directory = new URL('../../agent/js/', import.meta.url);
writeFileSync(new URL('zones.txt', directory), lines.sort().join('\n') + '\n');

const offsets = (timeZone: string) =>
  ['2005-04-15', '2024-01-15', '2025-04-05', '2026-07-15'].map((day) => {
    const format = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' });
    const text = format.formatToParts(new Date(`${day}T12:00:00Z`)).find((part) => part.type === 'timeZoneName')!.value;
    const [, sign, hours, minutes] = /^GMT(?:([+-])(\d\d):(\d\d))?$/.exec(text)!;
    return sign ? Number(sign + '1') * (Number(hours) * 60 + Number(minutes)) : 0;
  });
const others = [
  '', ' ', 'Asia/Singapore ', ' Asia/Singapore', 'a\u017Fia/singapore', 'as\u0131a/singapore', '\u212Auwait', 'Asia/Beijing', 'Asia', 'Asia/',
  '/UTC', '../UTC', 'Asia//Singapore', 'America\\New_York', 'Local', 'local', 'localtime', 'posixrules', 'Factory', 'Etc/Unknown', 'Z', 'GMT+8', 'UTC+8',
  '+08:00', '+0800', '+08', '-03:30', '-00:00', '\u221208:00', '+8', '+24:00', '+23:59', '+08:60', '+08:00:00', 'ASIA/SINGAPORE', 'aSiA/sInGaPoRe',
  'Asia/Singapore UTC', 'act australia/darwin', 'undefined', 'null',
];
const cases = [...lines.map((line) => line.split(' ')[0].toLowerCase()), ...others];
writeFileSync(
  new URL('testdata/zones.jsonl', directory),
  cases.map((name) => JSON.stringify([name, resolve(name) ? offsets(name) : null])).join('\n') + '\n',
);
