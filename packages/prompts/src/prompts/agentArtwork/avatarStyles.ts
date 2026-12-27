/**
 * Avatar-only style presets, each a physical or drawn medium. Covers do not
 * offer them.
 *
 * Ids are the file names of the reference images (see `agentAvatarStyleImage`
 * in the client) and are saved on the agent profile — never rename one.
 */
export const AGENT_AVATAR_STYLES = [
  'colored-pencil',
  'oil-pastel',
  'painted-canvas',
  'ink-wash',
  'cyanotype',
  'rubber-stamp',
  'monotype',
  'halftone',
  'fuse-beads',
  'tattoo-flash',
  'graffiti',
  'fashion-sketch',
  'crochet',
  'painted-leather',
  'papier-mache',
  'anime-soft',
  'anime-cel',
  'flat-big-head',
] as const;

export type AgentAvatarStyle = (typeof AGENT_AVATAR_STYLES)[number];

/**
 * Name the look, never the sheet it sits on: "painted on leather" or "on cream
 * paper" makes the model draw that sheet behind the character, and the cut-out
 * then keeps it.
 */
export const AVATAR_STYLE_DIRECTIONS: Record<AgentAvatarStyle, string> = {
  'anime-cel':
    'modern anime cel shading: crisp lineart, flat cel shadows, vivid teal and coral accents, friendly and expressive',
  'anime-soft':
    'a contemporary anime key visual: clean delicate lineart, large expressive eyes, soft cel shading, luminous pastel palette, friendly and warm',
  'colored-pencil':
    'a colored pencil illustration: visible pencil strokes, soft paper texture, layered warm colors, hand-drawn outline, gentle shading, contemporary picture-book feel',
  'crochet':
    'a crochet amigurumi doll: chunky yarn loops, visible crochet stitches, soft handmade doll face, warm colorful yarn, cozy and tactile',
  'cyanotype':
    'a cyanotype print: strictly Prussian blue monochrome with cream highlights and no other color, high contrast, soft paper texture, handmade sun-print feel',
  'fashion-sketch':
    'a fashion illustration: loose expressive brush lines, elongated elegant shapes, limited palette with cobalt, cream and coral, paper texture, modern editorial feel',
  'flat-big-head':
    'a flat big-head cartoon: oversized head, thick black outline, flat solid colors, simple dot eyes and a small smile, minimal shading, bold graphic shapes, contemporary sticker feel',
  'fuse-beads':
    'a fuse bead pixel portrait: tiny colorful beads, visible melted bead grid, handcrafted mosaic, bright limited palette, bold simplified face, playful and tactile',
  'graffiti':
    'graffiti spray paint: bold spray outlines, soft airbrushed color, bright coral, mint and blue, street art energy, simplified face',
  'halftone':
    'an offset print: visible halftone dots, bold flat color blocks, slight registration offset, high contrast, editorial poster feel',
  'ink-wash':
    'an ink and watercolor wash portrait: loose black ink linework, limited coral and teal washes, quick hand-drawn energy, contemporary editorial illustration',
  'monotype':
    'a monotype print: painterly smudged ink, soft wiped textures, one-off print feel, limited palette of deep indigo, coral and cream, paper grain',
  'oil-pastel':
    'a thick oil pastel impasto portrait: bold waxy strokes, visible texture, rich saturated colors, simplified facial shapes, handmade zine feel',
  'painted-canvas':
    'a hand-painted acrylic figure: visible brushstrokes, fine weave texture inside the paint, bold simplified face, warm editorial palette, handmade painterly feel',
  'painted-leather':
    'a hand-painted figure: fine leather-like grain inside the paint, warm tan and cobalt colors, bold hand-painted lines, handmade craft feel',
  'papier-mache':
    'a papier-mache sculpture: rough paper pulp texture, matte handmade surface, visible fibers, bold simplified face, warm cream paper with cobalt blue painted accents',
  'rubber-stamp':
    'a two-color rubber stamp print: deep blue and warm orange ink over a solid cream figure, every unprinted part of the face and clothes stays cream, hand-carved edges, slight misregistration, uneven ink pressure, bold simplified face',
  'tattoo-flash':
    'a tattoo flash illustration: bold black outlines, limited red, teal and cream fills, flat graphic shapes, slightly wobbly hand-drawn line, high contrast',
};

const AVATAR_STYLE_SET = new Set<string>(AGENT_AVATAR_STYLES);

export const isAgentAvatarStyle = (style?: string | null): style is AgentAvatarStyle =>
  !!style && AVATAR_STYLE_SET.has(style);

/**
 * These styles draw people whose clothes and medium vary too much to leave the
 * backdrop color to the model: it picked blue behind a cyanotype and cream behind
 * a cream skirt, and the cut-out took parts of the character with it. Soft violet
 * is rare in all of these palettes, and stays unobtrusive where a trace of it is
 * left; the cyanotype is blue only, so its opposite is safer there.
 */
const SOFT_VIOLET = { hex: '#B794F6', name: 'soft violet', rgb: [183, 148, 246] } as const;
const AMBER = { hex: '#F2B33D', name: 'amber', rgb: [242, 179, 61] } as const;

export const keyColorOf = (style: AgentAvatarStyle) =>
  style === 'cyanotype' ? AMBER : SOFT_VIOLET;

/**
 * The backdrop color a style's prompt asks for, or `undefined` when the model
 * picks it. The cut-out looks for exactly this color.
 */
export const artworkBackdropColor = (
  style?: string | null,
): [number, number, number] | undefined =>
  isAgentAvatarStyle(style) ? [...keyColorOf(style).rgb] : undefined;
