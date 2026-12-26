// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { artboards, projects, tasks } from '../../../schemas';
import { ArtboardModel } from '../../artboard';
import { WorkModel } from '..';
import { parseArtboardShellChange } from '../artboardShellResult';
import { cleanupWorkTestData, seedWorkTestData, serverDB, topicId, userId } from './_fixtures';

const projectId = 'prj_artboard_shell';
let artboardId: string;

beforeEach(async () => {
  await seedWorkTestData();
  await serverDB.insert(projects).values({ id: projectId, name: 'Onboarding', userId });
  await serverDB.insert(tasks).values({
    createdByUserId: userId,
    id: 'task_artboard_shell',
    identifier: 'T-9',
    instruction: 'design onboarding',
    seq: 9,
  });
  const board = await new ArtboardModel(serverDB, userId).create({
    projectId,
    taskId: 'task_artboard_shell',
    title: '首次进入',
  });
  artboardId = board.id;
});

afterEach(async () => {
  await serverDB.delete(tasks).where(eq(tasks.id, 'task_artboard_shell'));
  await cleanupWorkTestData();
});

const line = () => `artboard ${artboardId} · revision 1 · 0 groups · 0 boards`;

describe('parseArtboardShellChange', () => {
  it('reads the board id from a successful lh artboard create', () => {
    expect(
      parseArtboardShellChange({
        command: `lh artboard create --title '首次进入'`,
        exitCode: 0,
        output: 'art_1 created\nartboard art_1 · revision 1 · 2 groups · 4 boards\n',
      }),
    ).toEqual({ artboardId: 'art_1', changeType: 'created' });
  });

  it('unwraps the codex shell wrapper and reads --json output', () => {
    expect(
      parseArtboardShellChange({
        command: `/bin/zsh -lc "lh artboard create --title x --json"`,
        exitCode: 0,
        output: JSON.stringify({ artboard: { id: 'art_2', revision: 1 }, changedIds: [] }),
      }),
    ).toEqual({ artboardId: 'art_2', changeType: 'created' });
  });

  it('recognises the CLI path the app hands to an agent', () => {
    const output = 'artboard art_4 · revision 1 · 0 groups · 0 boards';
    for (const program of [
      '"$LOBEHUB_CLI"',
      '"${LOBEHUB_CLI}"',
      '"${LOBEHUB_CLI:-lh}"',
      '/tmp/app/bin/lobehub',
      'lobe',
    ])
      expect(
        parseArtboardShellChange({
          command: `/bin/zsh -lc '${program} artboard create --title x'`,
          exitCode: 0,
          output,
        }),
      ).toEqual({ artboardId: 'art_4', changeType: 'created' });
  });

  it('recognises the CLI held in a variable of any name, in a script after a heredoc', () => {
    // A real run: the agent kept the CLI in $LH and wrote the ops with a heredoc first.
    const command = [
      `cd /tmp/portal && cat > ops.json <<'EOF'`,
      `[{"type":"addGroup","ref":"gj","group":{"kind":"journey","title":"发现与使用"}}]`,
      'EOF',
      `LH=\${LOBEHUB_CLI:-lh}; $LH artboard create --title "门户" --ops @ops.json 2>&1 | head -40`,
    ].join('\n');

    expect(
      parseArtboardShellChange({
        command,
        exitCode: 0,
        output: line().replace(artboardId, 'art_5'),
      }),
    ).toEqual({ artboardId: 'art_5', changeType: 'created' });
    expect(
      parseArtboardShellChange({
        command: `"\${CLI}" artboard update art_6 --revision 1 --ops '[]'`,
        exitCode: 0,
        output: 'artboard art_6 · revision 2 · 1 groups · 1 boards',
      }),
    ).toEqual({ artboardId: 'art_6', changeType: 'updated' });
  });

  it('reads the board id from --json output cut short, or leaves a create without one', () => {
    const json = JSON.stringify(
      { id: 'art_7', url: 'https://x/resource/artboards/art_7', artboard: { content: {} } },
      null,
      2,
    );
    const cut = (text: string) => text.split('\n').slice(0, 3).join('\n');
    const command = 'lh artboard create --title x --json | head -3';

    expect(parseArtboardShellChange({ command, exitCode: 0, output: cut(json) })).toEqual({
      artboardId: 'art_7',
      changeType: 'created',
    });
    expect(
      parseArtboardShellChange({
        command,
        exitCode: 0,
        output: cut(JSON.stringify({ artboard: { acceptanceId: null, content: {} } }, null, 2)),
      }),
    ).toEqual({ changeType: 'created' });
  });

  it('reads an update as a new version of the board named in the command', () => {
    expect(
      parseArtboardShellChange({
        command: `lh artboard update art_3 --revision 1 --ops '[]'`,
        exitCode: 0,
        output: 'artboard art_3 · revision 2 · 1 groups · 1 boards',
      }),
    ).toEqual({ artboardId: 'art_3', changeType: 'updated' });
  });

  it('falls back from output it cannot parse without guessing an id', () => {
    const unparsable = [
      'command failed: not json at all',
      JSON.stringify({ changedIds: [] }),
      JSON.stringify('art_9'),
    ];

    for (const output of unparsable) {
      const parsed = parseArtboardShellChange({
        command: 'lh artboard create --json',
        exitCode: 0,
        output,
      });

      // A create keeps its change type so the caller can look the board up in
      // the conversation, but the parser must not invent an id.
      expect(parsed).toEqual({ changeType: 'created' });
      expect(parsed?.artboardId).toBeUndefined();
    }

    // An update with neither a target nor a parsable output carries nothing.
    expect(
      parseArtboardShellChange({ command: 'lh artboard update', exitCode: 0, output: 'nope' }),
    ).toBeNull();
  });

  it('ignores failed runs, reads and other programs', () => {
    const output = 'artboard art_3 · revision 2 · 1 groups · 1 boards';
    expect(
      parseArtboardShellChange({ command: 'lh artboard create --title x', exitCode: 1, output }),
    ).toBeNull();
    expect(
      parseArtboardShellChange({
        command: `lh artboard update art_3 --revision 1 --ops '[]'`,
        exitCode: 1,
        output,
      }),
    ).toBeNull();
    expect(
      parseArtboardShellChange({ command: 'lh artboard read art_3', exitCode: 0, output }),
    ).toBeNull();
    expect(
      parseArtboardShellChange({ command: 'echo artboard create', exitCode: 0, output }),
    ).toBeNull();
  });
});

describe('WorkModel.registerShellArtboardResult', () => {
  it('registers the created board under the run’s root operation', async () => {
    const work = await new WorkModel(serverDB, userId).registerShellArtboardResult({
      data: { command: `lh artboard create --title '首次进入'`, exitCode: 0, output: line() },
      messageId: null,
      rootOperationId: 'op-hetero-1',
      toolCallId: 'call-shell-1',
      toolIdentifier: 'codex',
      toolName: 'command_execution',
      topicId,
    });

    expect(work).toMatchObject({ resourceId: artboardId, title: '首次进入', type: 'artboard' });
    const summaries = await new WorkModel(serverDB, userId).listSummariesByRootOperations({
      includeArtboardWorks: true,
      rootOperationIds: ['op-hetero-1'],
    });
    expect(summaries['op-hetero-1']).toHaveLength(1);
  });

  it('registers the newest board of the conversation for a create whose output lost the id', async () => {
    const made = await new ArtboardModel(serverDB, userId).create({ title: '门户', topicId });

    const work = await new WorkModel(serverDB, userId).registerShellArtboardResult({
      data: {
        command: `LH=\${LOBEHUB_CLI:-lh}; $LH artboard create --title 门户 --json | head -5`,
        exitCode: 0,
        output: '{\n  "artboard": {\n    "acceptanceId": null,',
      },
      rootOperationId: 'op-hetero-3',
      toolIdentifier: 'claude-code',
      toolName: 'Bash',
      topicId,
    });

    expect(work).toMatchObject({ resourceId: made.id, title: '门户', type: 'artboard' });
  });

  it('picks the board created last, even after an older board of the conversation was edited', async () => {
    const model = new ArtboardModel(serverDB, userId);
    const older = await model.create({ title: '旧画板', topicId });
    await serverDB
      .update(artboards)
      .set({ createdAt: new Date(Date.now() - 60 * 60 * 1000) })
      .where(eq(artboards.id, older.id));
    const made = await model.create({ title: '新画板', topicId });
    await model.touch(older.id);

    const work = await new WorkModel(serverDB, userId).registerShellArtboardResult({
      data: {
        command: `lh artboard create --title 新画板 --json >/dev/null; lh artboard update ${older.id} --revision 1 --ops '[]' >/dev/null`,
        exitCode: 0,
        output: '',
      },
      rootOperationId: 'op-hetero-4',
      toolIdentifier: 'claude-code',
      toolName: 'Bash',
      topicId,
    });

    expect(work).toMatchObject({ resourceId: made.id, title: '新画板' });
  });

  it('registers nothing for a board id it cannot find', async () => {
    expect(
      await new WorkModel(serverDB, userId).registerShellArtboardResult({
        data: {
          command: 'lh artboard create --title x',
          exitCode: 0,
          output: 'artboard art_missing · revision 1 · 0 groups · 0 boards',
        },
        toolIdentifier: 'codex',
        toolName: 'command_execution',
      }),
    ).toBeNull();
  });

  it('does not adopt a board created too long ago for this run', async () => {
    const board = await new ArtboardModel(serverDB, userId).create({ title: '旧画板', topicId });
    await serverDB
      .update(artboards)
      .set({ createdAt: new Date(Date.now() - 60 * 60 * 1000) })
      .where(eq(artboards.id, board.id));

    expect(
      await new WorkModel(serverDB, userId).registerShellArtboardResult({
        data: { command: 'lh artboard create --title 新画板', exitCode: 0, output: 'not json' },
        toolIdentifier: 'codex',
        toolName: 'command_execution',
        topicId,
      }),
    ).toBeNull();
  });

  it('registers nothing for a create with no conversation to look the board up in', async () => {
    expect(
      await new WorkModel(serverDB, userId).registerShellArtboardResult({
        data: { command: 'lh artboard create --title 首次进入', exitCode: 0, output: 'not json' },
        toolIdentifier: 'codex',
        toolName: 'command_execution',
      }),
    ).toBeNull();
  });

  it('ignores data that is not a shell record', async () => {
    const model = new WorkModel(serverDB, userId);
    const base = { toolIdentifier: 'codex', toolName: 'command_execution', topicId };

    expect(await model.registerShellArtboardResult({ ...base, data: null })).toBeNull();
    expect(
      await model.registerShellArtboardResult({ ...base, data: 'lh artboard create' }),
    ).toBeNull();
    expect(
      await model.registerShellArtboardResult({ ...base, data: { command: 42, output: line() } }),
    ).toBeNull();
    expect(
      await model.registerShellArtboardResult({
        ...base,
        data: { command: 'lh artboard create --title x', exitCode: '0', output: '' },
      }),
    ).toBeNull();
    expect(
      await model.registerShellArtboardResult({
        ...base,
        data: { command: 'lh artboard create --title x', exitCode: 0, output: 42 },
      }),
    ).toBeNull();
  });

  it('moves the card to the later run when the board is updated', async () => {
    const model = new WorkModel(serverDB, userId);
    const base = { toolIdentifier: 'codex', toolName: 'command_execution', topicId };
    await model.registerShellArtboardResult({
      ...base,
      data: { command: `lh artboard create --title '首次进入'`, exitCode: 0, output: line() },
      rootOperationId: 'op-hetero-1',
      toolCallId: 'call-shell-1',
    });
    await model.registerShellArtboardResult({
      ...base,
      data: {
        command: `"$LOBEHUB_CLI" artboard update ${artboardId} --revision 1 --ops '[]'`,
        exitCode: 0,
        output: line(),
      },
      rootOperationId: 'op-hetero-2',
      toolCallId: 'call-shell-2',
    });

    const summaries = await model.listSummariesByRootOperations({
      includeArtboardWorks: true,
      rootOperationIds: ['op-hetero-1', 'op-hetero-2'],
    });
    expect(summaries['op-hetero-1']).toHaveLength(0);
    expect(summaries['op-hetero-2']).toHaveLength(1);
    expect(summaries['op-hetero-2'][0]).toMatchObject({ resourceId: artboardId });
  });
});
