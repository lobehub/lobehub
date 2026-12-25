import fs from 'node:fs';
import path from 'node:path';

import { type Command, InvalidArgumentError, Option } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../../api/client';
import { getSlideApi, type SlideEdit, type SlideWriteResult } from '../../api/slide';
import { outputJson, printTable, timeAgo, truncate } from '../../utils/format';
import { uploadLocalFile } from '../../utils/uploadLocalFile';
import { resolveUrlBuilder, resourcePath, withUrl, withUrls } from '../resourceUrl';
import {
  collectSlot,
  edit,
  escapeHtml,
  isSlideRef,
  parseDeckId,
  parseNumber,
  parsePosition,
  parseSlideNumbers,
  readJson,
  toEdits,
} from './input';
import {
  readPage,
  type UploadPicture,
  uploadPictures,
  uploadPicturesIn,
  withPictures,
} from './pictures';

type JsonOption = { json?: boolean | string };

const ELEMENT = 'Element, such as s256/3; see `lh slide read`';
const SLIDE = 'Slide, such as s256; see `lh slide read`';

/** Uploads a file for a deck; in a public agent's run it is as visible as that agent. */
const upload = async (filePath: string): Promise<string> => {
  const { id } = await uploadLocalFile(await getTrpcClient(), filePath, {
    conversationAgentId: process.env.LOBEHUB_AGENT_ID?.trim() || undefined,
  });
  return id;
};

/** `withPictures` that leaves no picture behind on a server without decks. */
const withDeckPictures = <T>(prepare: (upload: UploadPicture) => Promise<T>) => {
  let available: Promise<unknown> | undefined;
  return withPictures(async (filePath) => {
    available ??= getSlideApi().then((slides) => slides.guide());
    await available;
    return upload(filePath);
  }, prepare);
};

const deckUrl = async (fileId: string) =>
  (await resolveUrlBuilder(await getTrpcClient()))(resourcePath.file({ id: fileId }));

const printOutcome = ({ checked, names = [], newSlides = [], notices = [] }: SlideWriteResult) => {
  if (newSlides.length > 0) console.log(`  Slides added: ${newSlides.join(', ')}`);
  if (names.length > 0) {
    console.log(`  Refs: ${names.map(({ name, ref }) => `${name} = ${ref}`).join(', ')}`);
  }
  if (notices.length > 0) {
    console.log(pc.yellow('  Probably wrong, take a look:'));
    for (const notice of notices) console.log(`  - ${notice}`);
  } else if (checked) {
    console.log(pc.dim('  Checked: no text overflows and nothing overlaps.'));
  }
};

const save = async (
  fileId: string,
  edits: SlideEdit[],
  { draft, json }: JsonOption & { draft?: boolean },
) => {
  const slides = await getSlideApi();
  const result = await slides.edit({ edits, fileId, ...(draft && { draft }) });
  if (json !== undefined) return outputJson(result, json);
  console.log(
    `${pc.green('✓')} Saved ${pc.bold(result.title)} ${pc.dim(`version ${result.version}${result.draft ? ', draft' : ''}`)}`,
  );
  printOutcome(result);
};

const pagesOf = (files: string[]) =>
  withDeckPictures(async (uploadPicture) => {
    const pages: string[] = [];
    for (const file of files) pages.push(await readPage(file, uploadPicture));
    return pages;
  });

export function registerSlideCommand(program: Command) {
  const slide = program
    .command('slide')
    .description('Create PowerPoint decks (.pptx) kept in LobeHub and change them in place')
    .addHelpText(
      'after',
      `
A deck is named by its id (file_…) or link, a slide by its ref (s256), an element by s256/3.
\`lh slide read <id>\` prints the refs. They stay the same when slides move.

Examples:
  lh slide create "Quarterly review"
  lh slide text file_… s256/2 "New title"
  lh slide add file_… --html page.html
  lh slide view file_… --slides 1-3`,
    );

  /** Every command that takes a deck. */
  const deckCommand = (name: string, description: string, args: Record<string, string> = {}) => {
    const command = slide
      .command(name)
      .description(description)
      .argument('<id>', 'Deck id or link', parseDeckId);
    for (const [arg, about] of Object.entries(args)) command.argument(arg, about);
    return command.option('--json [fields]', 'Output JSON');
  };

  // --- Decks ---

  slide
    .command('create [title]')
    .description('Create a deck: with one empty slide, from HTML pages, or from a JSON file')
    .option('--html <files...>', 'One HTML file per slide, in order')
    .option('--css <file>', 'With --html: a stylesheet all slides share, also later ones')
    .option('--from <file>', 'JSON with every slide, or - for stdin; see `lh slide guide`')
    .option('--accent <color>', 'Color the deck is built from, as #rrggbb')
    .addOption(new Option('--theme <theme>', 'Background').choices(['light', 'dark']))
    .option('--json [fields]', 'Output JSON')
    .action(
      async (
        title: string | undefined,
        options: JsonOption & {
          accent?: string;
          css?: string;
          from?: string;
          html?: string[];
          theme?: string;
        },
      ) => {
        if (options.from && (options.html || options.css)) {
          throw new Error('Pass either --from or --html, not both.');
        }
        if (options.css && !options.html) throw new Error('--css goes with --html.');
        // Before any upload, so that a deck that cannot be made leaves no pictures behind.
        const named = (name?: unknown): string => {
          if (typeof name !== 'string' || !name.trim()) throw new Error('The deck needs a title.');
          return name;
        };
        let name = options.from ? '' : named(title);
        let deck: Record<string, unknown> = {};
        if (options.from) {
          const content = await readJson(options.from, options.from);
          if (!content || typeof content !== 'object' || Array.isArray(content)) {
            throw new Error('Expected a JSON object with the slides; see `lh slide guide`.');
          }
          name = named(title ?? (content as { title?: unknown }).title);
          const folder = options.from.trimStart().startsWith('{')
            ? process.cwd()
            : path.dirname(path.resolve(options.from));
          deck = await withDeckPictures((uploadPicture) =>
            uploadPicturesIn(content as Record<string, unknown>, folder, uploadPicture),
          );
        } else if (options.html) {
          const { css, html } = options;
          deck = await withDeckPictures(async (uploadPicture) => {
            const slides: object[] = [];
            for (const file of html) slides.push({ html: await readPage(file, uploadPicture) });
            if (!css) return { slides };
            const text = await fs.promises.readFile(css, 'utf8');
            const folder = path.dirname(path.resolve(css));
            return { css: await uploadPictures(text, folder, uploadPicture, 'css'), slides };
          });
        }
        const slides = await getSlideApi();
        const result = await slides.create({
          deck: {
            ...deck,
            ...(options.accent && { accentColor: options.accent }),
            ...(options.theme && { theme: options.theme }),
            title: name,
          },
        });
        const url = await deckUrl(result.fileId);
        if (options.json !== undefined) return outputJson({ ...result, url }, options.json);
        console.log(`${pc.green('✓')} Created ${pc.bold(result.title)} ${result.fileId}`);
        if (url) console.log(`  ${url}`);
        printOutcome(result);
      },
    );

  slide
    .command('import <file>')
    .description('Upload a .pptx file from this computer as a deck')
    .option('--json [fields]', 'Output JSON')
    .action(async (file: string, { json }: JsonOption) => {
      if (!/\.pptx$/i.test(file)) throw new Error('Only .pptx files can become a deck.');
      const slides = await getSlideApi();
      // Before the upload, so that nothing is left behind where decks are not available.
      await slides.guide();
      const deck = await slides.open({ fileId: await upload(file) });
      const url = await deckUrl(deck.fileId);
      if (json !== undefined) return outputJson({ ...deck, url }, json);
      console.log(`${pc.green('✓')} Imported ${pc.bold(deck.title)} ${deck.fileId}`);
      if (url) console.log(`  ${url}`);
    });

  slide
    .command('list')
    .description('List your decks, those of this conversation first')
    .option('--json [fields]', 'Output JSON')
    .action(async ({ json }: JsonOption) => {
      const decks = await (await getSlideApi()).list();
      if (json !== undefined) {
        const toUrl = await resolveUrlBuilder(await getTrpcClient());
        return outputJson(
          withUrls(decks, toUrl, ({ fileId }) => resourcePath.file({ id: fileId })),
          json,
        );
      }
      if (decks.length === 0) return console.log('No decks yet.');
      printTable(
        decks.map((deck) => [
          deck.fileId,
          truncate(deck.title, 40),
          String(deck.version),
          timeAgo(deck.updatedAt),
        ]),
        ['ID', 'TITLE', 'VERSION', 'UPDATED'],
      );
    });

  deckCommand('read', 'Print the refs, places, text and notes of the slides')
    .option('--slides <numbers>', 'Only these, e.g. 1-3,5', parseSlideNumbers)
    .action(async (fileId: string, options: JsonOption & { slides?: number[] }) => {
      const deck = await (await getSlideApi()).read({ fileId, slides: options.slides });
      if (options.json !== undefined) {
        const toUrl = await resolveUrlBuilder(await getTrpcClient());
        return outputJson(
          withUrl(deck, toUrl, resourcePath.file({ id: deck.fileId })),
          options.json,
        );
      }
      console.log(`${pc.bold(deck.title)} ${pc.dim(`version ${deck.version}`)}\n\n${deck.outline}`);
    });

  deckCommand('view', 'Save slides as pictures, to look at them')
    .option('--slides <numbers>', 'Which ones, e.g. 1-3,5; all by default', parseSlideNumbers)
    .option('-o, --output <folder>', 'Folder for the pictures', 'slides')
    .action(async (fileId: string, options: JsonOption & { output: string; slides?: number[] }) => {
      const slides = await getSlideApi();
      const saved: { path: string; slide: number }[] = [];
      let wanted = options.slides;
      await fs.promises.mkdir(options.output, { recursive: true });
      // The server draws a few per call.
      for (;;) {
        const view = await slides.view({ fileId, slides: wanted });
        for (const { slide: number, url } of view.images) {
          const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
          if (!response.ok) {
            throw new Error(`Slide ${number} could not be downloaded: HTTP ${response.status}`);
          }
          const file = path.resolve(options.output, `slide-${number}.jpg`);
          await fs.promises.writeFile(file, Buffer.from(await response.arrayBuffer()));
          saved.push({ path: file, slide: number });
        }
        const all =
          options.slides ?? Array.from({ length: view.slideCount }, (_, index) => index + 1);
        wanted = all.filter((number) => !saved.some((item) => item.slide === number));
        if (wanted.length === 0 || view.images.length === 0) break;
      }
      if (options.json !== undefined) return outputJson(saved, options.json);
      for (const { path: file, slide: number } of saved) console.log(`${number}  ${file}`);
    });

  deckCommand('pull', 'Download the deck as a .pptx file')
    .option('-o, --output <file>', 'Where to save it; the name of the deck by default')
    .option('--force', 'Replace a file that is there')
    .action(async (fileId: string, options: JsonOption & { force?: boolean; output?: string }) => {
      const deck = await (await getSlideApi()).get({ fileId });
      const file = path.resolve(options.output ?? path.basename(deck.name));
      if (!options.force && fs.existsSync(file)) {
        throw new Error(`${file} exists. Pass --force to replace it, or -o for another name.`);
      }
      const response = await fetch(deck.url, { signal: AbortSignal.timeout(300_000) });
      if (!response.ok) {
        throw new Error(`The deck could not be downloaded: HTTP ${response.status}`);
      }
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, Buffer.from(await response.arrayBuffer()));
      if (options.json !== undefined) {
        return outputJson({ path: file, version: deck.version }, options.json);
      }
      console.log(`${pc.green('✓')} ${file} ${pc.dim(`version ${deck.version}`)}`);
    });

  // --- One change ---

  deckCommand('text', 'Set the text of an element', {
    '<ref>': ELEMENT,
    '<text>': 'All of the new text, or what takes the place of --find; \\n starts a paragraph',
  })
    .option('--find <text>', 'Replace only these words, which must appear once')
    .option('--row <number>', 'Table row', parsePosition)
    .option('--column <number>', 'Table column', parsePosition)
    .action(
      (
        fileId: string,
        shape: string,
        text: string,
        { find, json, ...cell }: JsonOption & { column?: number; find?: string; row?: number },
      ) => {
        const value = text.replaceAll('\\n', '\n');
        return save(
          fileId,
          [
            find === undefined
              ? edit('setText', { shape, text: value, ...cell })
              : edit('replaceText', { find, replace: value, shape, ...cell }),
          ],
          { json },
        );
      },
    );

  deckCommand('notes', 'Set the speaker notes of a slide', {
    '<slide>': SLIDE,
    '<text>': 'The whole notes; \\n starts a paragraph',
  }).action((fileId: string, ref: string, text: string, options: JsonOption) =>
    save(fileId, [edit('setNotes', { slide: ref, text: text.replaceAll('\\n', '\n') })], options),
  );

  deckCommand('style', 'Give elements CSS and leave the rest of them; a slide takes background', {
    '<refs>': 'Elements, separated by commas, or a slide',
    '<css>': 'Such as "color:#e4572e; font-size:32px"',
  })
    .option('--find <text>', 'Style only these words')
    .option('--row <number>', 'Table row', parsePosition)
    .option('--column <number>', 'Table column', parsePosition)
    .action(
      async (
        fileId: string,
        refs: string,
        css: string,
        { json, ...where }: JsonOption & { column?: number; find?: string; row?: number },
      ) =>
        save(
          fileId,
          [
            edit('styleShapes', {
              css: await withDeckPictures((uploadPicture) =>
                uploadPictures(css, process.cwd(), uploadPicture, 'css'),
              ),
              shapes: refs.split(',').map((ref) => ref.trim()),
              ...where,
            }),
          ],
          { json },
        ),
    );

  deckCommand('move', 'Move or resize an element, in points; or move a slide with --after', {
    '<ref>': 'Element, such as s256/3, or slide, such as s256',
  })
    .option('--x <points>', 'Left edge', parseNumber)
    .option('--y <points>', 'Top edge', parseNumber)
    .option('--width <points>', 'Width', parseNumber)
    .option('--height <points>', 'Height', parseNumber)
    .option('--after <slide>', 'Slide to go behind, or "start"')
    .addOption(
      new Option('--order <order>', 'What covers what').choices([
        'front',
        'back',
        'forward',
        'backward',
      ]),
    )
    .action(
      (
        fileId: string,
        ref: string,
        {
          after,
          json,
          order,
          ...box
        }: JsonOption & {
          after?: string;
          height?: number;
          order?: string;
          width?: number;
          x?: number;
          y?: number;
        },
      ) => {
        const moved = Object.keys(box).length > 0;
        if (isSlideRef(ref)) {
          if (!after || moved || order) throw new Error('A slide moves with --after <slide>.');
          return save(fileId, [edit('moveSlide', { after, slide: ref })], { json });
        }
        if (after || (!moved && !order)) {
          throw new Error('An element moves with --x, --y, --width, --height or --order.');
        }
        return save(
          fileId,
          [
            ...(moved ? [edit('moveShape', { shape: ref, ...box })] : []),
            ...(order ? [edit('orderShape', { order, shape: ref })] : []),
          ],
          { json },
        );
      },
    );

  deckCommand('add', 'Add a slide, or draw HTML on one with --on')
    .option('--html <files...>', 'HTML files: one new slide each')
    .option('--layout <name>', 'Layout of the new slide, as `lh slide read` lists them')
    .option('--title <text>', 'Text of the title slot')
    .option('--subtitle <text>', 'Text of the subtitle slot')
    .option('--slot <name=text>', 'Text of another slot; can be repeated', collectSlot)
    .option('--notes <text>', 'Speaker notes')
    .option('--after <slide>', 'Slide to go behind, or "start"; the end by default')
    .option('--on <slide>', 'Draw the HTML on top of this slide instead')
    .option('--x <points>', 'With --on: left edge', parseNumber)
    .option('--y <points>', 'With --on: top edge', parseNumber)
    .option('--width <points>', 'With --on: width', parseNumber)
    .option('--height <points>', 'With --on: height', parseNumber)
    .action(
      async (
        fileId: string,
        options: JsonOption & {
          after?: string;
          height?: number;
          html?: string[];
          layout?: string;
          notes?: string;
          on?: string;
          slot?: Record<string, string>;
          subtitle?: string;
          title?: string;
          width?: number;
          x?: number;
          y?: number;
        },
      ) => {
        const { after, height, json, layout, notes, on, subtitle, title, width, x, y } = options;
        const texts = Object.entries({ subtitle, title, ...options.slot }).flatMap(
          ([name, text]) => (text === undefined ? [] : [[name, escapeHtml(text)]]),
        );
        const slots = texts.length > 0 ? Object.fromEntries(texts) : undefined;
        const placed = [x, y, width, height].some((value) => value !== undefined);
        if (on) {
          if (!options.html) throw new Error('--on needs --html <file>.');
          if (layout || slots || notes || after) {
            throw new Error('--on draws on a slide that exists: only --x, --y, --width, --height.');
          }
          const pages = await pagesOf(options.html);
          return save(
            fileId,
            pages.map((html) => edit('addHtml', { height, html, slide: on, width, x, y })),
            { json },
          );
        }
        if (placed) throw new Error('--x, --y, --width and --height go with --on.');
        const pages = options.html ? await pagesOf(options.html) : [undefined];
        return save(
          fileId,
          pages.map((html, index) =>
            edit('addSlide', {
              // The files stay in their order behind the slide that was named.
              after: index > 0 && after ? `page-${index}` : after,
              html,
              layout,
              notes,
              ref: pages.length > 1 && after ? `page-${index + 1}` : undefined,
              slots,
            }),
          ),
          { json },
        );
      },
    );

  deckCommand('redraw', 'Draw an element, or everything on a slide, anew from HTML', {
    '<ref>': 'Element, such as s256/3, or slide, such as s256',
  })
    .requiredOption('--html <file>', 'HTML file')
    .action(async (fileId: string, ref: string, options: JsonOption & { html: string }) => {
      const [html] = await pagesOf([options.html]);
      return save(
        fileId,
        [edit('replaceHtml', { html, [isSlideRef(ref) ? 'slide' : 'shape']: ref })],
        options,
      );
    });

  deckCommand('copy', 'Duplicate a slide', { '<slide>': SLIDE })
    .option('--after <slide>', 'Slide to go behind, or "start"')
    .action((fileId: string, ref: string, { after, json }: JsonOption & { after?: string }) =>
      save(fileId, [edit('duplicateSlide', { after, slide: ref })], { json }),
    );

  deckCommand('layout', 'Put a slide on another layout', {
    '<slide>': SLIDE,
    '<name>': 'Name of the layout, as `lh slide read` lists them',
  }).action((fileId: string, ref: string, layout: string, options: JsonOption) =>
    save(fileId, [edit('setLayout', { layout, slide: ref })], options),
  );

  deckCommand('rm', 'Delete elements or slides', {
    '<refs...>': 'Elements, such as s256/3, or slides, such as s256',
  }).action((fileId: string, refs: string[], options: JsonOption) =>
    save(
      fileId,
      refs.map((ref) =>
        isSlideRef(ref) ? edit('deleteSlide', { slide: ref }) : edit('deleteShape', { shape: ref }),
      ),
      options,
    ),
  );

  deckCommand('table', 'Add or delete a row or column of a table', {
    '<ref>': ELEMENT,
    '<action>': 'add-row, add-column, rm-row or rm-column',
  })
    .requiredOption('--at <number>', 'Row or column the change is made at', parsePosition)
    .option('--before', 'Add it before that one instead of after')
    .option('--cells <texts...>', 'Text of the new cells')
    .action(
      (
        fileId: string,
        shape: string,
        action: string,
        {
          at,
          before,
          cells,
          json,
        }: JsonOption & { at: number; before?: boolean; cells?: string[] },
      ) => {
        const [, verb, line] = /^(add|rm)-(row|column)$/.exec(action) ?? [];
        if (!line) {
          throw new InvalidArgumentError('Expected add-row, add-column, rm-row or rm-column.');
        }
        const adds = verb === 'add';
        if (!adds && (before || cells)) throw new Error('--before and --cells go with add.');
        return save(
          fileId,
          [
            edit(`${adds ? 'insert' : 'delete'}${line === 'row' ? 'Row' : 'Column'}`, {
              [line]: at,
              cells,
              position: before ? 'before' : undefined,
              shape,
            }),
          ],
          { json },
        );
      },
    );

  // --- Many changes ---

  deckCommand('edit', 'Make many changes at once: all are saved as one version, or none')
    .requiredOption('--edits <json>', 'JSON array of edits, a file with it, or - for stdin')
    .option('--draft', 'Start a draft: later commands go into this version until `lh slide finish`')
    .action(async (fileId: string, options: JsonOption & { draft?: boolean; edits: string }) => {
      const edits = toEdits(await readJson(options.edits, 'The edit list'));
      const fromFile = options.edits !== '-' && !/^\s*[[{]/.test(options.edits);
      const folder = fromFile ? path.dirname(path.resolve(options.edits)) : process.cwd();
      return save(
        fileId,
        await withDeckPictures((uploadPicture) => uploadPicturesIn(edits, folder, uploadPicture)),
        options,
      );
    });

  deckCommand('finish', 'End a draft: the next change makes a new version').action(
    async (fileId: string, { json }: JsonOption) => {
      const deck = await (await getSlideApi()).finish({ fileId });
      if (json !== undefined) return outputJson(deck, json);
      console.log(
        `${pc.green('✓')} Finished ${pc.bold(deck.title)} ${pc.dim(`version ${deck.version}`)}`,
      );
    },
  );

  slide
    .command('guide')
    .description('Print how to write slides in HTML, and every edit with its fields')
    .action(async () => console.log((await (await getSlideApi()).guide()).text));
}
