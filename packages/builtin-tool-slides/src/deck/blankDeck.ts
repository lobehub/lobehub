import { strToU8, zipSync } from 'fflate';

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const TYPE = 'application/vnd.openxmlformats-officedocument';

export const DECK_WIDTH = 960;
export const DECK_HEIGHT = 540;
/** Left and right margin of every layout, in points. */
export const DECK_MARGIN = 56;

export interface DeckTheme {
  accent: string;
  /** Cover, section and other full-color pages. */
  accentDeep: string;
  /** Quiet pieces of the accent: bands, corners, large figures in the back. */
  accentSoft: string;
  background: string;
  /** Hairlines between rows and columns. */
  line: string;
  /** Text on `accent`. */
  onAccent: string;
  /** Text on `accentDeep`. */
  onDeep: string;
  onDeepMuted: string;
  /** Card and panel fill behind text. */
  surface: string;
  text: string;
  textMuted: string;
}

export const DEFAULT_ACCENT = '#2F5BFF';

const channels = (color: string) =>
  [1, 3, 5].map((start) => Number.parseInt(color.slice(start, start + 2), 16));

/** `amount` of `color` over `base`. */
export const mix = (color: string, base: string, amount: number) => {
  const under = channels(base);
  return `#${channels(color)
    .map((value, index) =>
      Math.round(value * amount + under[index] * (1 - amount))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`.toUpperCase();
};

const luminance = (color: string) => {
  const [r, g, b] = channels(color).map((value) => {
    const share = value / 255;
    return share <= 0.040_45 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const contrast = (a: string, b: string) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

/** The accent, moved toward `target` until it can carry text on `background`. */
const readable = (accent: string, background: string, target: string) => {
  let color = accent;
  for (let step = 1; step <= 10 && contrast(color, background) < 3.2; step++) {
    color = mix(target, accent, step / 10);
  }
  return color;
};

/** Every neutral carries a little of the accent, so one color sets the whole deck. */
export const resolveDeckTheme = (options: {
  accentColor?: string;
  theme?: 'dark' | 'light';
}): DeckTheme => {
  const chosen = (options.accentColor ?? DEFAULT_ACCENT).toUpperCase();
  const dark = options.theme === 'dark';
  const background = dark ? mix(chosen, '#0E1014', 0.05) : '#FFFFFF';
  const accent = readable(chosen, background, dark ? '#FFFFFF' : '#000000');
  const accentDeep = mix(chosen, '#07090F', dark ? 0.2 : 0.34);
  return {
    accent,
    accentDeep,
    accentSoft: mix(chosen, background, dark ? 0.26 : 0.16),
    background,
    line: dark ? mix(chosen, '#343942', 0.14) : mix(chosen, '#DDE0E6', 0.1),
    onAccent: contrast(accent, '#FFFFFF') >= 3 ? '#FFFFFF' : '#0C0F16',
    onDeep: '#FFFFFF',
    onDeepMuted: mix(chosen, '#C9CEDA', 0.14),
    surface: dark ? mix(chosen, '#1A1D23', 0.08) : mix(chosen, '#F7F8FA', 0.045),
    text: dark ? '#F4F5F7' : mix(chosen, '#0E1118', 0.07),
    textMuted: dark ? mix(chosen, '#A9AFBA', 0.08) : mix(chosen, '#565C68', 0.08),
  };
};

const hex = (color: string) => color.slice(1).toUpperCase();
const emu = (points: number) => Math.round(points * 12_700);

const relationships = (entries: [type: string, target: string][]) =>
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries
    .map(
      ([type, target], index) =>
        `<Relationship Id="rId${index + 1}" Type="${REL}/${type}" Target="${target}"/>`,
    )
    .join('')}</Relationships>`;

const GROUP =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const MAPPING = '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>';

type Frame = [x: number, y: number, width: number, height: number];

interface PlaceholderOptions {
  anchor?: 'b' | 'ctr' | 't';
  /** Scheme color of the text; the master decides when left out. */
  color?: string;
  frame?: Frame;
  /** No bullet, no indent. */
  plain?: boolean;
  size?: number;
}

const placeholder = (
  id: number,
  name: string,
  ph: string,
  prompt: string,
  { anchor, color, frame, plain, size }: PlaceholderOptions = {},
) => {
  const xfrm = frame
    ? `<a:xfrm><a:off x="${emu(frame[0])}" y="${emu(frame[1])}"/><a:ext cx="${emu(frame[2])}" cy="${emu(frame[3])}"/></a:xfrm>`
    : '';
  const fill = color
    ? `<a:solidFill><a:srgbClr val="${hex(color)}"/></a:solidFill>`
    : plain
      ? '<a:solidFill><a:schemeClr val="tx2"/></a:solidFill>'
      : '';
  const list = size
    ? `<a:lstStyle><a:lvl1pPr${plain ? ' marL="0" indent="0"><a:buNone/>' : '>'}<a:defRPr sz="${size * 100}">${fill}</a:defRPr></a:lvl1pPr></a:lstStyle>`
    : '<a:lstStyle/>';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr><p:spPr>${xfrm}</p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0"${anchor ? ` anchor="${anchor}"` : ''}><a:normAutofit/></a:bodyPr>${list}<a:p><a:r><a:rPr lang="en-US"/><a:t>${prompt}</a:t></a:r></a:p></p:txBody></p:sp>`;
};

const preset = (name: string) => `<a:prstGeom prst="${name}"><a:avLst/></a:prstGeom>`;

/** Layout artwork: it shows on every slide of the layout and stays out of the way while editing. */
const art = (id: number, geometry: string, frame: Frame, color: string) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Art ${id}"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(frame[0])}" y="${emu(frame[1])}"/><a:ext cx="${emu(frame[2])}" cy="${emu(frame[3])}"/></a:xfrm>${geometry}<a:solidFill><a:srgbClr val="${hex(color)}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>`;

type Corner = 'bl' | 'br' | 'tl' | 'tr';

/**
 * A quarter circle filling a square tile, its center in `corner`. A path in the
 * shape's own size: macOS previews leave out the preset pie, and scale no paths.
 */
const quarter = (id: number, x: number, y: number, size: number, corner: Corner, color: string) => {
  const side = emu(size);
  const point = (px: number, py: number) => {
    const [left, top] = [Math.round(px * side), Math.round(py * side)];
    return `<a:pt x="${corner.endsWith('r') ? side - left : left}" y="${corner.startsWith('t') ? side - top : top}"/>`;
  };
  const curve = `<a:moveTo>${point(0, 0)}</a:moveTo><a:cubicBezTo>${point(0.5523, 0)}${point(1, 0.4477)}${point(1, 1)}</a:cubicBezTo><a:lnTo>${point(0, 1)}</a:lnTo><a:close/>`;
  return art(
    id,
    `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${side}" h="${side}">${curve}</a:path></a:pathLst></a:custGeom>`,
    [x, y, size, size],
    color,
  );
};

/**
 * Our layout files are numbered from 901, a number no other template reaches:
 * a snapshot names the layout file of a slide but not the layout.
 */
const layoutFile = (index: number) => `slideLayout${901 + index}.xml`;
const layoutPath = (index: number) => `ppt/slideLayouts/${layoutFile(index)}`;

/** By position in `layoutParts`. */
export const LAYOUT_PATHS = {
  content: layoutPath(1),
  cover: layoutPath(0),
  quote: layoutPath(5),
  section: layoutPath(4),
  titleOnly: layoutPath(2),
} as const;

/** Whether a slide uses one of our layouts, which come with a plain title-only one. */
export const isDeckLayout = (path?: string | null) =>
  !!path && /\/slideLayout90[1-6]\.xml$/.test(path);

/** Frames the slides are laid out in, in points. */
export const FRAMES = {
  coverSubtitle: [DECK_MARGIN, 404, 480, 80],
  coverTitle: [DECK_MARGIN, 150, 500, 230],
  list: [384, 56, DECK_WIDTH - 384 - DECK_MARGIN, 420],
  listTitle: [DECK_MARGIN, 56, 224, 300],
  quote: [DECK_MARGIN + 40, 172, 720, 240],
  quoteSource: [DECK_MARGIN + 40, 404, 720, 40],
  sectionSubtitle: [DECK_MARGIN, 396, 560, 88],
  sectionTitle: [DECK_MARGIN, 190, 560, 190],
  title: [DECK_MARGIN, 44, DECK_WIDTH - DECK_MARGIN * 2, 72],
} satisfies Record<string, Frame>;

/** Text sizes of the placeholders above. */
export const SIZES = {
  coverSubtitle: 20,
  coverTitle: 52,
  list: 22,
  listTitle: 32,
  quote: 48,
  quoteSource: 18,
  sectionSubtitle: 20,
  sectionTitle: 48,
  title: 30,
} as const;

const footer = (id: number, deckTitle: string, color: string) => {
  const box = (at: number, frame: Frame, align: 'l' | 'r', run: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${at}" name="Footer ${at}"/><p:cNvSpPr txBox="1"/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(frame[0])}" y="${emu(frame[1])}"/><a:ext cx="${emu(frame[2])}" cy="${emu(frame[3])}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="${align}"/>${run}</a:p></p:txBody></p:sp>`;
  const style = `<a:rPr lang="en-US" sz="1000"><a:solidFill><a:srgbClr val="${hex(color)}"/></a:solidFill></a:rPr>`;
  const y = 502;
  return (
    box(
      id,
      [DECK_MARGIN, y, 600, 16],
      'l',
      deckTitle ? `<a:r>${style}<a:t>${escapeXml(deckTitle)}</a:t></a:r>` : '',
    ) +
    box(
      id + 1,
      [DECK_WIDTH - DECK_MARGIN - 60, y, 60, 16],
      'r',
      `<a:fld id="{5B1D9C0E-7C2B-4B55-9E55-2C6A7A4D3F10}" type="slidenum">${style}<a:t>‹#›</a:t></a:fld>`,
    )
  );
};

const escapeXml = (value: string) =>
  value
    .replaceAll(/[^\t\n\r\u0020-\uFFFD]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

interface LayoutPart {
  background?: string;
  name: string;
  shapes: string;
  type: string;
}

const TILE = DECK_HEIGHT / 3;

const layoutParts = (theme: DeckTheme, deckTitle: string): LayoutPart[] => {
  const right = DECK_WIDTH - TILE;
  const middle = right - TILE;
  return [
    {
      background: theme.accentDeep,
      name: 'Cover',
      shapes:
        art(10, preset('rect'), [right, 0, TILE, TILE], theme.accent) +
        quarter(11, right, 0, TILE, 'bl', theme.accentSoft) +
        quarter(12, middle, TILE, TILE, 'br', theme.accent) +
        quarter(13, right, TILE, TILE, 'tl', theme.onDeep) +
        art(14, preset('ellipse'), [middle, TILE * 2, TILE, TILE], theme.accentSoft) +
        art(15, preset('rect'), [right, TILE * 2, TILE, TILE], theme.accent) +
        quarter(16, right, TILE * 2, TILE, 'tr', theme.accentDeep) +
        placeholder(2, 'Title 1', 'type="ctrTitle"', 'Click to edit title', {
          anchor: 'b',
          color: theme.onDeep,
          frame: FRAMES.coverTitle,
          size: SIZES.coverTitle,
        }) +
        placeholder(3, 'Subtitle 2', 'type="subTitle" idx="1"', 'Click to edit subtitle', {
          color: theme.onDeepMuted,
          frame: FRAMES.coverSubtitle,
          plain: true,
          size: SIZES.coverSubtitle,
        }),
      type: 'title',
    },
    {
      name: 'List',
      shapes:
        art(10, preset('rect'), [0, 0, 328, DECK_HEIGHT], theme.surface) +
        quarter(11, 0, DECK_HEIGHT - 132, 132, 'bl', theme.accent) +
        quarter(12, 132, DECK_HEIGHT - 66, 66, 'bl', theme.accentSoft) +
        placeholder(2, 'Title 1', 'type="title"', 'Click to edit title', {
          anchor: 't',
          frame: FRAMES.listTitle,
          size: SIZES.listTitle,
        }) +
        placeholder(3, 'Content 2', 'idx="1"', 'Click to edit text', {
          anchor: 'ctr',
          frame: FRAMES.list,
        }),
      type: 'obj',
    },
    {
      name: 'Title Only',
      shapes:
        footer(20, deckTitle, theme.textMuted) +
        placeholder(2, 'Title 1', 'type="title"', 'Click to edit title'),
      type: 'titleOnly',
    },
    { name: 'Blank', shapes: '', type: 'blank' },
    {
      background: theme.accent,
      name: 'Section',
      shapes:
        placeholder(2, 'Title 1', 'type="title"', 'Click to edit title', {
          anchor: 'b',
          color: theme.onAccent,
          frame: FRAMES.sectionTitle,
          size: SIZES.sectionTitle,
        }) +
        placeholder(3, 'Text 2', 'type="body" idx="1"', 'Click to edit text', {
          color: theme.onAccent,
          frame: FRAMES.sectionSubtitle,
          plain: true,
          size: SIZES.sectionSubtitle,
        }),
      type: 'secHead',
    },
    {
      background: theme.accentSoft,
      name: 'Quote',
      shapes:
        quarter(10, DECK_WIDTH - TILE, DECK_HEIGHT - TILE, TILE, 'br', theme.accent) +
        placeholder(2, 'Title 1', 'type="title"', 'Click to edit title', {
          anchor: 't',
          frame: FRAMES.quote,
          size: SIZES.quote,
        }) +
        placeholder(3, 'Text 2', 'type="body" idx="1"', 'Click to edit text', {
          frame: FRAMES.quoteSource,
          plain: true,
          size: SIZES.quoteSource,
        }),
      type: 'obj',
    },
  ];
};

const level = (index: number, size: number, options: { bullet: boolean; color: string }) => {
  const margin = options.bullet ? 285_750 + index * 342_900 : 0;
  return `<a:lvl${index + 1}pPr marL="${margin}" indent="${options.bullet ? -285_750 : 0}" algn="l" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="${options.bullet ? 115_000 : 105_000}"/></a:lnSpc><a:spcBef><a:spcPts val="${options.bullet ? 2000 : 0}"/></a:spcBef>${options.bullet ? '<a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>' : '<a:buNone/>'}<a:defRPr sz="${size * 100}"${options.bullet ? '' : ' b="1"'} kern="1200"><a:solidFill><a:schemeClr val="${options.color}"/></a:solidFill><a:latin typeface="+mn-lt"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${index + 1}pPr>`;
};

/** East Asian fonts by script, as Office themes do: a viewer without them picks its own sans. */
const fontScheme = (tag: 'majorFont' | 'minorFont') =>
  `<a:${tag}><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Hans" typeface="微软雅黑"/><a:font script="Hant" typeface="微軟正黑體"/><a:font script="Jpan" typeface="Yu Gothic"/><a:font script="Hang" typeface="맑은 고딕"/></a:${tag}>`;

const themePart = (theme: DeckTheme) => {
  const color = (name: string, value: string) =>
    `<a:${name}><a:srgbClr val="${hex(value)}"/></a:${name}>`;
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  return `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="LobeHub"><a:themeElements><a:clrScheme name="LobeHub">${color('dk1', theme.text)}${color('lt1', theme.background)}${color('dk2', theme.textMuted)}${color('lt2', theme.surface)}${color('accent1', theme.accent)}${color('accent2', '#13A8A8')}${color('accent3', '#F59E0B')}${color('accent4', '#E5484D')}${color('accent5', '#8E4EC6')}${color('accent6', '#30A46C')}${color('hlink', theme.accent)}${color('folHlink', theme.textMuted)}</a:clrScheme><a:fontScheme name="LobeHub">${fontScheme('majorFont')}${fontScheme('minorFont')}</a:fontScheme><a:fmtScheme name="LobeHub"><a:fillStyleLst>${solid.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${[6350, 12_700, 19_050].map((width) => `<a:ln w="${width}" cap="flat" cmpd="sng" algn="ctr">${solid}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>`).join('')}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${solid.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
};

/** A valid 16:9 deck with one blank slide and the themed layouts. */
export const buildBlankDeck = (theme: DeckTheme, deckTitle = ''): Uint8Array => {
  const layouts = layoutParts(theme, deckTitle);
  const overrides: [string, string][] = [
    ['ppt/presentation.xml', 'presentationml.presentation.main+xml'],
    ['ppt/presProps.xml', 'presentationml.presProps+xml'],
    ['ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster+xml'],
    ...layouts.map((_, index): [string, string] => [
      layoutPath(index),
      'presentationml.slideLayout+xml',
    ]),
    ['ppt/slides/slide1.xml', 'presentationml.slide+xml'],
    ['ppt/theme/theme1.xml', 'theme+xml'],
  ];
  const title = { bullet: false, color: 'tx1' };
  const body = { bullet: true, color: 'tx1' };

  const parts: Record<string, string> = {
    '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.map(([part, type]) => `<Override PartName="/${part}" ContentType="${TYPE}.${type}"/>`).join('')}</Types>`,
    '_rels/.rels': relationships([['officeDocument', 'ppt/presentation.xml']]),
    'ppt/_rels/presentation.xml.rels': relationships([
      ['slideMaster', 'slideMasters/slideMaster1.xml'],
      ['slide', 'slides/slide1.xml'],
      ['theme', 'theme/theme1.xml'],
      ['presProps', 'presProps.xml'],
    ]),
    'ppt/presProps.xml': `${XML}<p:presentationPr ${NS}/>`,
    'ppt/presentation.xml': `${XML}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="${emu(DECK_WIDTH)}" cy="${emu(DECK_HEIGHT)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': relationships([
      ...layouts.map((_, index): [string, string] => [
        'slideLayout',
        `../slideLayouts/${layoutFile(index)}`,
      ]),
      ['theme', '../theme/theme1.xml'],
    ]),
    'ppt/slideMasters/slideMaster1.xml': `${XML}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}${placeholder(2, 'Title Placeholder 1', 'type="title"', 'Click to edit title', { anchor: 't', frame: FRAMES.title })}${placeholder(3, 'Text Placeholder 2', 'type="body" idx="1"', 'Click to edit text', { frame: [DECK_MARGIN, 126, DECK_WIDTH - DECK_MARGIN * 2, 358] })}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst>${layouts.map((_, index) => `<p:sldLayoutId id="${2_147_483_649 + index}" r:id="rId${index + 1}"/>`).join('')}</p:sldLayoutIdLst><p:txStyles><p:titleStyle>${level(0, SIZES.title, title)}</p:titleStyle><p:bodyStyle>${[SIZES.list, 20, 18].map((size, index) => level(index, size, body)).join('')}</p:bodyStyle><p:otherStyle/></p:txStyles></p:sldMaster>`,
    'ppt/slides/_rels/slide1.xml.rels': relationships([
      ['slideLayout', `../slideLayouts/${layoutFile(3)}`],
    ]),
    'ppt/slides/slide1.xml': `${XML}<p:sld ${NS}><p:cSld><p:spTree>${GROUP}</p:spTree></p:cSld>${MAPPING}</p:sld>`,
    'ppt/theme/theme1.xml': themePart(theme),
  };
  layouts.forEach((layout, index) => {
    parts[layoutPath(index)] =
      `${XML}<p:sldLayout ${NS} type="${layout.type}" preserve="1"><p:cSld name="${layout.name}">${layout.background ? `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${hex(layout.background)}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` : ''}<p:spTree>${GROUP}${layout.shapes}</p:spTree></p:cSld>${MAPPING}</p:sldLayout>`;
    parts[`ppt/slideLayouts/_rels/${layoutFile(index)}.rels`] = relationships([
      ['slideMaster', '../slideMasters/slideMaster1.xml'],
    ]);
  });

  return zipSync(
    Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, strToU8(xml)])),
    // A fixed date keeps the bytes of the same deck the same.
    { mtime: new Date('1980-01-02T00:00:00Z') },
  );
};
