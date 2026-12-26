import { LOADING_FLAT } from '@lobechat/const';
import { describe, expect, it } from 'vitest';

import { hasDetachedBranch, parse, parseRunHistory } from '../index';
import type { FlatMessage, Message } from '../types';
import { inputs } from './fixtures';

const row = (
  id: string,
  role: string,
  parentId: string | null,
  at: number,
  extra: Record<string, unknown> = {},
) => ({ content: id, createdAt: at, id, parentId, role, updatedAt: at, ...extra }) as Message;

const calls = (...ids: string[]) =>
  ids.map((id) => ({ apiName: 'run', arguments: '{}', id, identifier: 'tool', type: 'builtin' }));

/** Ids the model gets, in order. A council block is for display only. */
const read = (flatList: FlatMessage[]): string[] =>
  flatList.flatMap((node) =>
    node.children?.length
      ? node.children.flatMap((child) =>
          child.council
            ? []
            : [child.id, ...(child.tools ?? []).flatMap((tool) => tool.result_msg_id ?? [])],
        )
      : [node.id],
  );

const member = (agentId: string, extra: Record<string, unknown> = {}) => ({
  agentId,
  metadata: { orchestrationRole: 'member', ...extra },
});

describe('parseRunHistory', () => {
  describe('a run on a branch the UI may not show', () => {
    const topic = (activeBranchIndex?: number) => [
      row('u', 'user', null, 1, { metadata: { activeBranchIndex } }),
      row('old', 'assistant', 'u', 2, { agentId: 'a', tools: calls('c1') }),
      row('old-result', 'tool', 'old', 3, { tool_call_id: 'c1' }),
      row('new', 'assistant', 'u', 4, { agentId: 'a', tools: calls('c2') }),
      row('new-result', 'tool', 'new', 5, { tool_call_id: 'c2' }),
      row('new-2', 'assistant', 'new-result', 6, { agentId: 'a' }),
    ];

    it.each([undefined, 0, 1, 2])('reads its own branch when the selection is %s', (index) => {
      const { flatList, messages } = parseRunHistory(topic(index), { rowIds: ['new', 'new-2'] });
      expect(read(flatList)).toEqual(['u', 'new', 'new-result', 'new-2']);
      if (index !== 1) {
        expect(messages.map(({ id }) => id)).toEqual(['u', 'new', 'new-result', 'new-2']);
      }
    });

    it('leaves the rows it was given untouched', () => {
      const rows = topic(0);
      const before = structuredClone(rows);
      parseRunHistory(rows, { rowIds: ['new', 'new-2'] });
      expect(rows).toEqual(before);
    });

    it('reads the displayed branch while the run has no row', () => {
      const { flatList } = parseRunHistory(topic(0), { rowIds: [] });
      expect(flatList).toEqual(parse(topic(0)).flatList);
    });

    it('reads the displayed list when a message joins it on the only branch', () => {
      const rows = [
        ...topic().filter(({ id }) => !id.startsWith('old')),
        row('steer', 'user', 'new-result', 7),
        row('new-3', 'assistant', 'steer', 8, { agentId: 'a' }),
      ].filter(({ id }) => id !== 'new-2');
      const { flatList, messages } = parseRunHistory(rows, { rowIds: ['new', 'steer', 'new-3'] });
      expect(flatList).toEqual(parse(rows).flatList);
      expect(messages).toBe(rows);
    });

    it('keeps its earlier steps when a message joins it from the branch the user looks at', () => {
      const rows = [
        ...topic(0),
        row('old-2', 'assistant', 'old-result', 4, { agentId: 'a' }),
        row('steer', 'user', 'old-2', 7),
      ];
      const own = ['new', 'new-2', 'steer'];
      expect(read(parseRunHistory(rows, { rowIds: own }).flatList)).toEqual([
        'u',
        'new',
        'new-result',
        'new-2',
        'steer',
      ]);

      // The step it leads to may even be created in the same millisecond.
      const next = row('new-3', 'assistant', 'steer', 7, { agentId: 'a' });
      const { flatList, messages } = parseRunHistory([...rows, next], {
        rowIds: [...own, 'new-3'],
      });
      expect(read(flatList)).toEqual(['u', 'new', 'new-result', 'new-2', 'steer', 'new-3']);
      // Where the message is stored does not change.
      expect(messages.find(({ id }) => id === 'steer')?.parentId).toBe('old-2');
    });

    it('goes back along its own branch through earlier turns', () => {
      const rows = [
        row('u1', 'user', null, 1),
        row('a1', 'assistant', 'u1', 2, { agentId: 'a', metadata: { activeBranchIndex: 0 } }),
        row('u2', 'user', 'a1', 3),
        row('a2', 'assistant', 'u2', 4, { agentId: 'a' }),
        row('u2-edited', 'user', 'a1', 5),
        row('a3', 'assistant', 'u2-edited', 6, { agentId: 'a' }),
      ];
      expect(read(parseRunHistory(rows, { rowIds: ['a3'] }).flatList)).toEqual([
        'u1',
        'a1',
        'u2-edited',
        'a3',
      ]);
    });
  });

  describe('a group member', () => {
    const round = (
      { council, selected }: { council?: boolean; selected?: number } = {},
      beta: Message[] = [
        row('b1', 'assistant', 's', 5, { ...member('beta'), tools: calls('cb') }),
        row('b1-result', 'tool', 'b1', 8, { tool_call_id: 'cb' }),
      ],
    ) => [
      row('u', 'user', null, 1),
      row('s', 'assistant', 'u', 2, {
        agentId: 'sup',
        metadata: { activeBranchIndex: selected, orchestrationRole: 'supervisor' },
        tools: council ? calls('c') : calls('c', 'd'),
      }),
      row('c-result', 'tool', 's', 3, {
        metadata: council ? { agentCouncil: true } : {},
        tool_call_id: 'c',
      }),
      ...(council ? [] : [row('d-result', 'tool', 's', 3, { tool_call_id: 'd' })]),
      row('a1', 'assistant', 's', 4, { ...member('alpha'), tools: calls('ca') }),
      row('a1-result', 'tool', 'a1', 6, { tool_call_id: 'ca' }),
      ...beta,
      row('a2', 'assistant', 'a1-result', 9, { agentId: 'alpha' }),
    ];
    const alpha = { memberSince: 4.5, rowIds: ['a1', 'a2'] };

    it.each([
      ['side by side', {}],
      ['in a council', { council: true }],
      ['while the UI shows the other member', { selected: 1 }],
      ['while the UI creates a branch', { selected: 2 }],
    ])('keeps its own turn and hides a member still running, %s', (_, shape) => {
      const ids = read(parseRunHistory(round(shape), alpha).flatList);
      expect(ids.filter((id) => id.startsWith('a'))).toEqual(['a1', 'a1-result', 'a2']);
      expect(ids.filter((id) => id.startsWith('b'))).toEqual([]);
      expect(ids.slice(0, 3)).toEqual(['u', 's', 'c-result']);
    });

    it.each([
      [
        'has written nothing yet',
        [row('b1', 'assistant', 's', 4, { ...member('beta'), content: '' })],
      ],
      [
        'has only its placeholder',
        [row('b1', 'assistant', 's', 4, { ...member('beta'), content: LOADING_FLAT })],
      ],
      [
        'is between two steps',
        [
          row('b1', 'assistant', 's', 4, { ...member('beta'), tools: calls('cb') }),
          row('b1-result', 'tool', 'b1', 4, { tool_call_id: 'cb' }),
        ],
      ],
      [
        'was filled in later',
        [row('b1', 'assistant', 's', 4, { ...member('beta'), updatedAt: 8 })],
      ],
    ])('hides a member of its round that %s', (_, beta) => {
      const ids = read(parseRunHistory(round({}, beta), alpha).flatList);
      expect(ids).not.toContain('b1');
      expect(ids).toContain('a2');
    });

    it.each([
      ['has no row yet', [] as string[], 3.5],
      ['has only a step whose earlier ones were compressed', ['a9'], 4.5],
    ])('hides a member still running when it %s', (_, rowIds, memberSince) => {
      const rows = [
        ...round({}, [row('b1', 'assistant', 's', 3, { ...member('beta'), content: '' })]).filter(
          ({ id }) => !id.startsWith('a'),
        ),
        row('a9', 'assistant', 'hidden', 9, { agentId: 'alpha' }),
      ].filter(({ id }) => id !== 'a9' || rowIds.includes(id));
      expect(read(parse(rows).flatList)).toContain('b1');
      const ids = read(parseRunHistory(rows, { memberSince, rowIds }).flatList);
      expect(ids).toEqual(['u', 's', 'c-result', 'd-result', ...rowIds]);
    });

    it.each([{}, { council: true }])(
      'reads a member of its round that was done before it (re)started: %o',
      (shape) => {
        const rows = round(shape, [row('b1', 'assistant', 's', 5, member('beta'))]);
        const ids = read(parseRunHistory(rows, { ...alpha, memberSince: 8.5 }).flatList);
        expect(ids).toEqual(expect.arrayContaining(['a1', 'a1-result', 'a2', 'b1']));
      },
    );

    it('keeps the answers of earlier rounds, also one that was cut short', () => {
      const rows = [
        row('u', 'user', null, 1),
        row('s1', 'assistant', 'u', 2, { agentId: 'sup', tools: calls('c1') }),
        row('r1', 'tool', 's1', 3, { tool_call_id: 'c1' }),
        row('b1', 'assistant', 's1', 4, { ...member('beta'), tools: calls('cb'), updatedAt: 99 }),
        row('b1-result', 'tool', 'b1', 5, { tool_call_id: 'cb' }),
        row('s2', 'assistant', 'r1', 6, { agentId: 'sup', tools: calls('c2') }),
        row('r2', 'tool', 's2', 7, { tool_call_id: 'c2' }),
        row('a1', 'assistant', 's2', 8, member('alpha')),
      ];
      const { flatList } = parseRunHistory(rows, { memberSince: 8.5, rowIds: ['a1'] });
      expect(flatList).toEqual(parse(rows).flatList);
      expect(read(flatList)).toEqual(expect.arrayContaining(['b1', 'b1-result', 'a1']));
    });

    it('does not change what the supervisor reads after members spoke one by one', () => {
      const rows = [...round(), row('s2', 'assistant', 'c-result', 10, { agentId: 'sup' })];
      const { flatList } = parseRunHistory(rows, { rowIds: ['s', 's2'] });
      expect(flatList).toEqual(parse(rows).flatList);
    });

    it('keeps each answer under its author', () => {
      const rows = round({ council: true }, [row('b1', 'assistant', 's', 5, member('beta'))]);
      const { flatList } = parseRunHistory(rows, { ...alpha, memberSince: 8.5 });
      const authors = flatList.map(({ agentId, id }) => [id, agentId]);
      expect(authors).toEqual(
        expect.arrayContaining([
          ['s', 'sup'],
          ['a1', 'alpha'],
          ['b1', 'beta'],
        ]),
      );
    });

    it('gives the supervisor its own steps after a broadcast, without the council', () => {
      const rows = [
        ...round({ council: true }),
        row('s2', 'assistant', 'c-result', 10, { agentId: 'sup', tools: calls('cs') }),
        row('s2-result', 'tool', 's2', 11, { tool_call_id: 'cs' }),
      ];
      // The display drops everything under the broadcast's tool result.
      expect(read(parse(rows).flatList)).toEqual(['u', 's', 'c-result']);
      expect(read(parseRunHistory(rows, { rowIds: ['s', 's2'] }).flatList)).toEqual([
        'u',
        's',
        'c-result',
        's2',
        's2-result',
      ]);
    });
  });

  describe('after a compaction', () => {
    // u -> old | new -> new-result -> tail; `new` and its result are in the group.
    const rows = [
      row('u', 'user', null, 1),
      row('group', 'compressedGroup', null, 5, { lastMessageId: 'new-result' }),
      row('old', 'assistant', 'u', 2, { agentId: 'a' }),
      row('tail', 'assistant', 'new-result', 6, { agentId: 'a' }),
    ];
    const parentIds = new Map([
      ['u', null],
      ['old', 'u'],
      ['new', 'u'],
      ['new-result', 'new'],
      ['tail', 'new-result'],
    ]);

    it('leaves out the answer its hidden steps replaced', () => {
      expect(hasDetachedBranch(rows, { rowIds: ['tail'] })).toBe(true);
      expect(read(parseRunHistory(rows, { rowIds: ['tail'] }).flatList)).toContain('old');

      const { flatList } = parseRunHistory(rows, { parentIds, rowIds: ['tail'] });
      expect(read(flatList)).toEqual(['u', 'group', 'tail']);
    });

    it('changes nothing when no other branch was ever written', () => {
      for (let size = 3; size <= 9; size += 1) {
        for (let from = 0; from < size; from += 1) {
          for (let to = from; to < size - 1; to += 1) {
            const role = (i: number) => (i === 0 ? 'user' : i % 2 ? 'assistant' : 'tool');
            const chain = Array.from({ length: size }, (_, i) =>
              row(`m${i}`, role(i), i ? `m${i - 1}` : null, i, {
                agentId: 'a',
                ...(i % 2 ? { tools: calls(`c${i + 1}`) } : { tool_call_id: `c${i}` }),
              }),
            );
            // The latest question stays outside the summary.
            const hidden = chain.slice(from, to + 1).filter(({ role }) => role !== 'user');
            if (hidden.length === 0) continue;
            const compacted = [
              ...chain.filter((message) => !hidden.includes(message)),
              row('group', 'compressedGroup', null, to, { lastMessageId: `m${to}` }),
            ];
            const position = {
              parentIds: new Map(chain.map(({ id, parentId }) => [id, parentId ?? null])),
              rowIds: compacted.filter(({ role }) => role === 'assistant').map(({ id }) => id),
            };
            expect(parseRunHistory(compacted, position).flatList, `${size}/${from}/${to}`).toEqual(
              parse(compacted).flatList,
            );
          }
        }
      }
    });

    it('needs no parent links when nothing was left beside the run', () => {
      const linear = rows.filter(({ id }) => id !== 'old');
      expect(hasDetachedBranch(linear, { rowIds: ['tail'] })).toBe(false);
    });
  });

  /** Small conversation trees with branches, members, councils and any selection. */
  const randomTree = (seed: number) => {
    let state = seed;
    const random = () => (state = (state * 1_664_525 + 1_013_904_223) >>> 0) / 2 ** 32;
    const rows = [row('m0', 'user', null, 0, { metadata: {} })];
    const size = 3 + Math.floor(random() * 12);
    for (let at = 1; at <= size; at += 1) {
      const parent = rows[random() < 0.5 ? rows.length - 1 : Math.floor(random() * rows.length)];
      const id = `m${at}`;
      if (parent.role === 'assistant' && random() < 0.45) {
        parent.tools = [...(parent.tools ?? []), ...calls(`c${at}`)] as Message['tools'];
        const metadata = random() < 0.1 ? { agentCouncil: true } : {};
        rows.push(row(id, 'tool', parent.id, at, { metadata, tool_call_id: `c${at}` }));
      } else if (parent.role === 'assistant' && random() < 0.35) {
        rows.push(row(id, 'user', parent.id, at, { metadata: {} }));
      } else {
        const isMember = parent.role !== 'user' && random() < 0.25;
        const agentId = isMember || random() < 0.1 ? 'b' : 'a';
        const metadata = isMember ? { orchestrationRole: 'member' } : {};
        rows.push(row(id, 'assistant', parent.id, at, { agentId, metadata }));
      }
    }
    for (const parent of rows) {
      const branches = rows.filter((r) => r.parentId === parent.id && r.role !== 'tool').length;
      if (branches > 0 && random() < 0.35)
        parent.metadata!.activeBranchIndex = Math.floor(random() * (branches + 1));
    }
    return rows;
  };

  it('always contains the whole run, and is the displayed list when that one does', () => {
    let hiddenRuns = 0;
    for (let seed = 1; seed <= 1500; seed += 1) {
      const rows = randomTree(seed);
      const byId = new Map(rows.map((message) => [message.id, message]));
      const displayed = parse(rows).flatList;
      const displayedIds = new Set(read(displayed));

      for (const leaf of rows.filter(({ role }) => role === 'assistant')) {
        const rowIds: string[] = [];
        let step: Message | undefined = leaf;
        while (step && (step.role === 'tool' || step.agentId === leaf.agentId)) {
          if (step.role === 'assistant') rowIds.push(step.id);
          step = step.parentId ? byId.get(step.parentId) : undefined;
        }

        const { flatList } = parseRunHistory(rows, { rowIds });
        expect(read(flatList), `seed ${seed}, leaf ${leaf.id}`).toEqual(
          expect.arrayContaining(rowIds),
        );
        if (rowIds.every((id) => displayedIds.has(id))) expect(flatList).toEqual(displayed);
        else hiddenRuns += 1;
      }
    }
    expect(hiddenRuns).toBeGreaterThan(1000);
  }, 30_000);

  const fixtures: [string, Message[]][] = Object.entries(inputs).flatMap(([group, value]) =>
    Array.isArray(value)
      ? [[group, value] as [string, Message[]]]
      : Object.entries(value).map(([name, rows]): [string, Message[]] => [
          `${group}/${name}`,
          rows as Message[],
        ]),
  );
  it.each(fixtures)('reads the displayed conversation for its last answer: %s', (_, rows) => {
    const { flatList } = parse(rows);
    const last = read(flatList)
      .filter((id) => rows.find((message) => message.id === id)?.role === 'assistant')
      .slice(-1);
    expect(parseRunHistory(rows, { rowIds: last }).flatList).toEqual(flatList);
  });
});
