import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TRPCClientError } from '@trpc/client';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SLIDES_NOT_ENABLED_MESSAGE } from '../../api/slide';
import { registerSlideCommand } from './index';

const mocks = vi.hoisted(() => {
  const cli = {
    create: { mutate: vi.fn() },
    edit: { mutate: vi.fn() },
    finish: { mutate: vi.fn() },
    get: { query: vi.fn() },
    guide: { query: vi.fn() },
    list: { query: vi.fn() },
    open: { mutate: vi.fn() },
    read: { query: vi.fn() },
    view: { mutate: vi.fn() },
  };
  return { cli, uploadLocalFile: vi.fn() };
});

vi.mock('../../api/client', () => ({
  getTrpcClient: async () => ({ fileEditor: { slides: { cli: mocks.cli } } }),
}));
vi.mock('../../utils/uploadLocalFile', () => ({ uploadLocalFile: mocks.uploadLocalFile }));
vi.mock('../resourceUrl', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveUrlBuilder: async () => (link: string) => `https://app.test${link}`,
}));

const DECK = 'file_deck1';
let folder: string;
let log: ReturnType<typeof vi.spyOn>;

const lh = async (...args: string[]) => {
  const program = new Command().exitOverride().configureOutput({ writeErr: () => {} });
  registerSlideCommand(program);
  for (const command of program.commands[0].commands) {
    command.exitOverride().configureOutput({ writeErr: () => {} });
  }
  await program.parseAsync(['node', 'lh', 'slide', ...args]);
};

const missing = new TRPCClientError('No procedure found on path "fileEditor.slides.cli.guide"', {
  result: { error: { data: { code: 'NOT_FOUND' } } } as any,
});

/** The edits a command sends. */
const editsOf = async (...args: string[]) => {
  mocks.cli.edit.mutate.mockClear();
  await lh(...args);
  expect(mocks.cli.edit.mutate).toHaveBeenCalledTimes(1);
  return mocks.cli.edit.mutate.mock.calls[0][0].edits;
};

const printed = () => log.mock.calls.map(([line]: unknown[]) => line).join('\n');

const write = (name: string, content: string) => {
  const file = path.join(folder, name);
  fs.writeFileSync(file, content);
  return file;
};

beforeEach(() => {
  vi.stubEnv('LOBEHUB_JWT', '');
  vi.stubEnv('LOBEHUB_OPERATION_ID', '');
  vi.stubEnv('LOBEHUB_AGENT_ID', '');
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-slide-'));
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
  for (const { mutate, query } of Object.values(mocks.cli) as any[]) (mutate ?? query).mockReset();
  mocks.cli.create.mutate.mockResolvedValue({ fileId: DECK, title: 'A.pptx', version: 1 });
  mocks.cli.edit.mutate.mockResolvedValue({ fileId: DECK, title: 'A.pptx', version: 2 });
  mocks.uploadLocalFile.mockReset().mockResolvedValue({ id: 'file_up' });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  log.mockRestore();
  fs.rmSync(folder, { force: true, recursive: true });
});

describe('lh slide: one change', () => {
  it.each<[string[], object[]]>([
    [['text', DECK, 's1/2', 'a\\nb'], [{ op: 'setText', shape: 's1/2', text: 'a\nb' }]],
    [
      ['text', DECK, 's1/2', 'new', '--find', 'old'],
      [{ find: 'old', op: 'replaceText', replace: 'new', shape: 's1/2' }],
    ],
    [
      ['text', DECK, 's1/2', 'x', '--row', '2', '--column', '3'],
      [{ column: 3, op: 'setText', row: 2, shape: 's1/2', text: 'x' }],
    ],
    [['notes', DECK, 's1', 'Hi'], [{ op: 'setNotes', slide: 's1', text: 'Hi' }]],
    [
      ['style', DECK, 's1/2, s1/3', 'color:#fff'],
      [{ css: 'color:#fff', op: 'styleShapes', shapes: ['s1/2', 's1/3'] }],
    ],
    [
      ['move', DECK, 's1/2', '--x', '-10', '--width', '20.5', '--order', 'front'],
      [
        { op: 'moveShape', shape: 's1/2', width: 20.5, x: -10 },
        { op: 'orderShape', order: 'front', shape: 's1/2' },
      ],
    ],
    [['move', DECK, 's1', '--after', 'start'], [{ after: 'start', op: 'moveSlide', slide: 's1' }]],
    [
      ['add', DECK, '--layout', 'cover', '--title', 'A & <B>', '--slot', 'body=x=1'],
      [{ layout: 'cover', op: 'addSlide', slots: { body: 'x=1', title: 'A &amp; &lt;B&gt;' } }],
    ],
    [['copy', DECK, 's1', '--after', 's2'], [{ after: 's2', op: 'duplicateSlide', slide: 's1' }]],
    [['layout', DECK, 's1', 'cover'], [{ layout: 'cover', op: 'setLayout', slide: 's1' }]],
    [
      ['rm', DECK, 's1/2', 's3'],
      [
        { op: 'deleteShape', shape: 's1/2' },
        { op: 'deleteSlide', slide: 's3' },
      ],
    ],
    [
      ['table', DECK, 's1/2', 'add-row', '--at', '2', '--cells', 'a', 'b'],
      [{ cells: ['a', 'b'], op: 'insertRow', row: 2, shape: 's1/2' }],
    ],
    [
      ['table', DECK, 's1/2', 'rm-column', '--at', '1'],
      [{ column: 1, op: 'deleteColumn', shape: 's1/2' }],
    ],
  ])('%j', async (args, edits) => {
    expect(await editsOf(...args)).toEqual(edits);
  });

  it.each([
    [['move', DECK, 's1', '--x', '1'], '--after'],
    [['move', DECK, 's1/2'], '--x'],
    [['add', DECK, '--on', 's1'], '--html'],
    [['add', DECK, '--x', '1'], '--on'],
    [['table', DECK, 's1/2', 'rm-row', '--at', '1', '--cells', 'a'], '--cells'],
    [['read', 'nothing'], 'file_'],
  ])('refuses %j', async (args, message) => {
    await expect(lh(...args)).rejects.toThrow(message);
    expect(mocks.cli.edit.mutate).not.toHaveBeenCalled();
  });

  it('adds HTML pages in their order behind the slide that is named', async () => {
    const pages = [write('1.html', '<p>1</p>'), write('2.html', '<p>2</p>')];
    expect(await editsOf('add', DECK, '--html', ...pages, '--after', 's1')).toEqual([
      { after: 's1', html: '<p>1</p>', op: 'addSlide', ref: 'page-1' },
      { after: 'page-1', html: '<p>2</p>', op: 'addSlide', ref: 'page-2' },
    ]);
  });

  it('draws anew a slide or an element', async () => {
    const page = write('1.html', '<p>1</p>');
    expect(await editsOf('redraw', DECK, 's1', '--html', page)).toEqual([
      { html: '<p>1</p>', op: 'replaceHtml', slide: 's1' },
    ]);
    expect(await editsOf('redraw', DECK, 's1/2', '--html', page)).toEqual([
      { html: '<p>1</p>', op: 'replaceHtml', shape: 's1/2' },
    ]);
  });
});

describe('lh slide edit', () => {
  it('uploads the pictures next to the file, as visible as the Agent of the run', async () => {
    vi.stubEnv('LOBEHUB_AGENT_ID', 'agent-1');
    write('a.png', 'x');
    const file = write(
      'edits.json',
      JSON.stringify([{ html: '<img src="a.png">', op: 'addSlide' }]),
    );
    expect(
      await editsOf('edit', `https://app.test/resource/file/${DECK}`, '--edits', file),
    ).toEqual([{ html: '<img src="file_up">', op: 'addSlide' }]);
    expect(mocks.uploadLocalFile).toHaveBeenCalledWith(
      expect.anything(),
      path.join(folder, 'a.png'),
      {
        conversationAgentId: 'agent-1',
      },
    );
    expect(mocks.cli.edit.mutate.mock.calls[0][0].fileId).toBe(DECK);
  });

  it('takes the list inline or in an object, and says what is wrong with others', async () => {
    const list = [{ op: 'deleteSlide', slide: 's1' }];
    expect(await editsOf('edit', DECK, '--edits', JSON.stringify(list))).toEqual(list);
    expect(await editsOf('edit', DECK, '--edits', JSON.stringify({ edits: list }))).toEqual(list);
    await expect(lh('edit', DECK, '--edits', '[{"type":"setText"}]')).rejects.toThrow(
      'Edit 1 has no "op"',
    );
    await expect(lh('edit', DECK, '--edits', '[{')).rejects.toThrow('is not valid JSON');
  });

  it('starts a draft and finishes it', async () => {
    const edits = [{ op: 'deleteSlide', slide: 's1' }];
    mocks.cli.edit.mutate.mockResolvedValue({
      draft: true,
      fileId: DECK,
      title: 'A.pptx',
      version: 2,
    });
    await lh('edit', DECK, '--edits', JSON.stringify(edits), '--draft');
    expect(mocks.cli.edit.mutate).toHaveBeenCalledWith({ draft: true, edits, fileId: DECK });
    expect(printed()).toContain('version 2, draft');

    mocks.cli.finish.mutate.mockResolvedValue({ fileId: DECK, title: 'A.pptx', version: 2 });
    await lh('finish', DECK);
    expect(mocks.cli.finish.mutate).toHaveBeenCalledWith({ fileId: DECK });
    expect(printed()).toContain('Finished');
  });

  it('names the run it is called in', async () => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-1');
    await lh('rm', DECK, 's1');
    expect(mocks.cli.edit.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op-1' }),
    );
  });
});

describe('lh slide create', () => {
  it('creates an empty deck and prints where it is', async () => {
    await lh('create', 'Q4', '--accent', '#112233');
    expect(mocks.cli.create.mutate).toHaveBeenCalledWith({
      deck: { accentColor: '#112233', title: 'Q4' },
    });
    expect(printed()).toContain(`https://app.test/resource/file/${DECK}`);
  });

  it('takes HTML pages with a stylesheet, or a JSON file whose title can be replaced', async () => {
    const page = write('1.html', '<p>1</p>');
    await lh('create', 'Q4', '--html', page, page, '--css', write('a.css', 'p{color:red}'));
    expect(mocks.cli.create.mutate).toHaveBeenLastCalledWith({
      deck: {
        css: 'p{color:red}',
        slides: [{ html: '<p>1</p>' }, { html: '<p>1</p>' }],
        title: 'Q4',
      },
    });

    const spec = write('deck.json', JSON.stringify({ slides: [{ html: 'x' }], title: 'Old' }));
    await lh('create', 'New', '--from', spec);
    expect(mocks.cli.create.mutate).toHaveBeenLastCalledWith({
      deck: { slides: [{ html: 'x' }], title: 'New' },
    });
    await lh('create', '--from', spec);
    expect(mocks.cli.create.mutate.mock.lastCall![0].deck.title).toBe('Old');
    await expect(lh('create')).rejects.toThrow('needs a title');

    write('logo.png', 'x');
    const html = '<img src="logo.png">';
    await expect(lh('create', '--html', write('2.html', html))).rejects.toThrow('needs a title');
    await expect(
      lh('create', '--from', write('b.json', JSON.stringify({ slides: [{ html }] }))),
    ).rejects.toThrow('needs a title');
    expect(mocks.uploadLocalFile).not.toHaveBeenCalled();
  });
});

describe('lh slide on a server without decks', () => {
  it.each([
    ['create', 'Q4', '--html'],
    ['add', DECK, '--html'],
  ])('uploads no picture for %s', async (...args) => {
    mocks.cli.guide.query.mockRejectedValue(missing);
    write('logo.png', 'x');
    const page = write('1.html', '<img src="logo.png">');
    await expect(lh(...args, page)).rejects.toThrow(SLIDES_NOT_ENABLED_MESSAGE);
    expect(mocks.uploadLocalFile).not.toHaveBeenCalled();
  });
});

describe('lh slide import', () => {
  it('uploads nothing to a server without decks', async () => {
    mocks.cli.guide.query.mockRejectedValue(missing);
    await expect(lh('import', write('a.pptx', 'x'))).rejects.toThrow(SLIDES_NOT_ENABLED_MESSAGE);
    expect(mocks.uploadLocalFile).not.toHaveBeenCalled();
  });

  it('opens the uploaded file as a deck', async () => {
    mocks.cli.open.mutate.mockResolvedValue({ fileId: 'file_up', title: 'a.pptx', version: 1 });
    await lh('import', write('a.pptx', 'x'));
    expect(mocks.cli.open.mutate).toHaveBeenCalledWith({ fileId: 'file_up' });
    expect(printed()).toContain('/resource/file/file_up');
  });
});

describe('lh slide view and pull', () => {
  it('asks again for the slides one call does not draw', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => new Response(url)),
    );
    mocks.cli.view.mutate.mockImplementation(async ({ slides = [1, 2, 3] }) => ({
      images: slides.slice(0, 2).map((slide: number) => ({ slide, url: `https://cdn/${slide}` })),
      slideCount: 3,
    }));
    await lh('view', DECK, '-o', path.join(folder, 'shots'));
    expect(mocks.cli.view.mutate.mock.calls.map(([input]) => input.slides)).toEqual([
      undefined,
      [3],
    ]);
    expect(fs.readdirSync(path.join(folder, 'shots'))).toEqual([
      'slide-1.jpg',
      'slide-2.jpg',
      'slide-3.jpg',
    ]);
  });

  it('downloads the deck, and replaces a file only when told to', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('v2')),
    );
    mocks.cli.get.query.mockResolvedValue({ name: 'A.pptx', url: 'https://cdn/a', version: 2 });
    const file = write('a.pptx', 'mine');
    await expect(lh('pull', DECK, '-o', file)).rejects.toThrow('--force');
    expect(fs.readFileSync(file, 'utf8')).toBe('mine');
    await lh('pull', DECK, '-o', file, '--force');
    expect(fs.readFileSync(file, 'utf8')).toBe('v2');
  });
});
