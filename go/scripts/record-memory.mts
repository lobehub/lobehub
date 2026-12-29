/**
 * Records what LobeHub makes of the messages a run holds in memory because one
 * of them is not stored: after it read the rows of the conversation, and after
 * a summary took the place of some. Each line is one call with its result.
 *
 *   TZ=UTC tsx --tsconfig ../tsconfig.json loop/scripts/record-memory.mts \
 *     <seed> <cases> | gzip -9n > loop/transcript/testdata/memory.jsonl.gz
 */
import path from 'node:path';

import { legacy } from './legacy-modules.mts';

type Any = any;

const load = legacy(path.resolve(import.meta.dirname, '../../..'));
const { applyCompressionToMessages, mergePersistedMessages } = load(
  'packages/agent-runtime/src/utils/messagePersistence.ts',
);

const [seed, count] = process.argv.slice(2).map(Number);
let state = seed;
const random = () => {
  state = (state + 0x6d_2b_79_f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const int = (max: number) => Math.floor(random() * max);
const chance = (share: number) => random() < share;
const pick = <T,>(values: T[]) => values[int(values.length)];

let serial = 0;
const id = (prefix: string) => `${prefix}${++serial}`;

/** An answer with its results: as the run holds them, and as they are stored. */
const step = (own: boolean, calls: string[], first = false) => {
  const answer = id('a');
  const made = calls.map((call) => ({ id: call }));
  const results = calls.map((call) => ({
    id: id('t'),
    parentId: answer,
    role: 'tool',
    tool_call_id: call,
  }));
  return {
    held: [
      {
        id: answer,
        role: 'assistant',
        ...(calls.length > 0 && { [chance(0.8) ? 'tool_calls' : 'tools']: made }),
      },
      // A read brings the results of several calls, so some are not there yet.
      ...results.filter(() => chance(0.6)).map((result) => ({ ...result, parentId: undefined })),
    ] as Any[],
    rows: [
      {
        id: answer,
        role: 'assistant',
        stored: true,
        ...(calls.length > 0 && { tools: made }),
        // The answer a run starts with does not name it before the run is claimed.
        ...(!(first && chance(0.5)) && {
          metadata: { operationId: own ? 'run' : 'another' },
        }),
      },
      ...results.map((result) => ({ ...result, stored: true })),
    ] as Any[],
    own,
  };
};
const calls = () =>
  Array.from({ length: pick([0, 1, 1, 2, 3]) }, () => pick(['c1', 'c2', 'c3', id('c')]));

const conversation = () => {
  const history: Any[] = [];
  for (let left = int(6); left > 0; left--)
    history.push(
      ...pick([
        () => [{ id: id('u'), role: 'user' }],
        () => step(false, calls()).rows,
        () => [{ id: id('g'), lastMessageId: id('x'), role: 'compressedGroup' }],
      ])(),
    );
  const held: Any[] = [...history];
  // Rows that were left out of the history on purpose, and one that was deleted.
  const rows: Any[] = history
    .flatMap((row) => [...(chance(0.1) ? step(false, calls()).rows : []), row])
    .filter(() => chance(0.95));
  // Members start side by side: the empty answer of another one is in the history.
  const beside: string[] = [];
  if (chance(0.3)) {
    const { held: seen, rows: stored } = step(false, []);
    held.push(...seen);
    rows.push(...stored);
    beside.push(seen[0].id);
  }
  if (chance(0.95)) held.push({ content: 'the prompt', role: 'user' });
  let placeholder: string | undefined;
  if (chance(0.05)) held.push({ content: 'an answer without a row', role: 'assistant' });
  const own = () => {
    const made = step(true, calls(), !placeholder);
    placeholder ??= made.held[0].id as string;
    return made;
  };
  for (let left = int(5); left > 0; left--) {
    const next = pick([
      own,
      own,
      () => {
        const [metadata, joined] = pick<[Any, boolean]>([
          [{ steer: true, steerOperationId: 'run' }, true],
          [{ steer: true, steerOperationId: 'run' }, true],
          [{ steer: true, steerOperationId: 'another' }, false],
          // "Send now" starts a turn of its own.
          [{ steer: true, steerOperationId: null }, false],
          [{ steer: true }, true],
          [{ steer: true }, false],
          [{ steerOperationId: 'run' }, false],
          [undefined, false],
        ]);
        const row = {
          id: id('u'),
          metadata,
          // Whatever it is, it can be stored below an answer of the run.
          parentId: joined || chance(0.5) ? held.at(-1)?.id : pick(rows)?.id,
          role: 'user',
        };
        return { held: joined && chance(0.5) ? [row] : [], rows: [{ ...row, stored: true }] };
      },
      // Somebody else answers at the same time.
      () => ({ held: [], rows: step(false, calls()).rows }),
      () => ({
        held: [],
        rows: [
          {
            id: id('t'),
            parentId: held.at(-1)?.id,
            role: 'tool',
            stored: true,
            tool_call_id: 'c1',
          },
        ],
      }),
    ])();
    held.push(...next.held);
    rows.push(...next.rows);
  }
  if (chance(0.2) && rows.length > 1) rows.push(...rows.splice(int(rows.length), 1));
  return { beside, held, placeholder: placeholder ?? 'none', rows };
};

const write = (helper: string, args: Any[], out: unknown) =>
  console.log(JSON.stringify({ args, helper, out }));

for (let n = 0; n < count; n++) {
  const { beside, held, placeholder, rows } = conversation();
  write(
    'merge',
    [held, rows, 'run', placeholder],
    mergePersistedMessages(structuredClone(held), structuredClone(rows), {
      assistantMessageId: placeholder,
      operationId: 'run',
    }),
  );

  // Another run may have put the shared history, or only its own steps, into a summary.
  const prompt = held.findIndex((message) => message.role === 'user' && !message.id);
  const shared = held.slice(0, Math.max(prompt, 0)).filter(({ id }) => !beside.includes(id));
  const theirs = [
    ...(chance(0.3) ? shared.slice(0, int(shared.length + 1)) : []),
    ...held.filter(({ id }) => beside.includes(id) && chance(0.6)),
  ];
  const memberOf = (message: Any) =>
    message.role === 'compressedGroup' ? message.lastMessageId : message.id;

  const stored = held.filter((message) => message.id && !theirs.includes(message));
  const end = int(stored.length + 1);
  const covered = stored.slice(0, end).filter(() => chance(0.9));
  const taken = covered
    .filter(({ role }) => role !== 'compressedGroup')
    .map((message) => message.id);
  const sources = covered
    .filter(({ role }) => role === 'compressedGroup')
    .map((message) => message.id);
  if (chance(0.1)) taken.push(id('gone'));
  const remaining = stored.filter((message) => ![...taken, ...sources].includes(message.id));
  const summaries = ['summary', ...(theirs.length > 0 ? ['other'] : [])].map((group) => ({
    id: group,
    role: 'compressedGroup',
  }));
  write(
    'compress',
    [held, taken, sources, theirs.map(memberOf)],
    applyCompressionToMessages(
      held,
      [...summaries, ...remaining] as Any,
      { messageGroupId: 'summary', messageIds: taken, sourceGroupIds: sources },
      new Map([
        ...covered.map((message) => [memberOf(message), 'summary'] as const),
        ...theirs.map((message) => [memberOf(message), 'other'] as const),
      ]),
    ).map((message: Any) => message.id ?? null),
  );
}
