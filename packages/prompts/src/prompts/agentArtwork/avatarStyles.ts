/**
 * Avatar-only style presets. Each one is a physical or drawn medium, so its
 * backdrop (paper, canvas, wall, sky) is part of the look: avatars in these
 * styles keep it instead of being cut out to transparency.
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

interface AvatarStyleDirection {
  /** Used by avatars only; full bodies are cut out and need a keyable backdrop. */
  backdrop: string;
  /** Replaces `medium` on a full body, where the avatar wording lets the paper or leather leak into the cut-out. */
  fullBodyMedium?: string;
  medium: string;
}

export const AVATAR_STYLE_DIRECTIONS: Record<AgentAvatarStyle, AvatarStyleDirection> = {
  'anime-cel': {
    backdrop: 'a deep navy backdrop with dynamic rim lighting',
    medium:
      'modern anime cel shading: crisp lineart, flat cel shadows, vivid teal and coral accents, friendly and expressive',
  },
  'anime-soft': {
    backdrop: 'an airy, luminous sky with soft light bloom',
    medium:
      'a contemporary anime key visual: clean delicate lineart, large expressive eyes, soft cel shading, luminous pastel palette, friendly and warm',
  },
  'colored-pencil': {
    backdrop: 'warm cream paper, optionally with one loosely penciled color shape',
    medium:
      'a colored pencil illustration: visible pencil strokes, soft paper texture, layered warm colors, hand-drawn outline, gentle shading, contemporary picture-book feel',
  },
  'crochet': {
    backdrop: 'a plain dark studio backdrop',
    medium:
      'a crochet amigurumi doll: chunky yarn loops, visible crochet stitches, soft handmade doll face, warm colorful yarn, cozy and tactile',
  },
  'cyanotype': {
    backdrop: 'a deep Prussian blue ground with a slightly uneven sun-print edge',
    medium:
      'a cyanotype print: strictly Prussian blue monochrome with cream highlights and no other color, high contrast, soft paper texture, handmade sun-print feel',
  },
  'fashion-sketch': {
    backdrop: 'cream paper with a few loose brush accents',
    medium:
      'a fashion illustration: loose expressive brush lines, elongated elegant shapes, limited palette with cobalt, cream and coral, paper texture, modern editorial feel',
  },
  'flat-big-head': {
    backdrop: 'one plain dark solid color',
    medium:
      'a flat big-head cartoon: oversized head, thick black outline, flat solid colors, simple dot eyes and a small smile, minimal shading, bold graphic shapes, contemporary sticker feel',
  },
  'fuse-beads': {
    backdrop: 'a fully beaded color ground',
    medium:
      'a fuse bead pixel portrait: tiny colorful beads, visible melted bead grid, handcrafted mosaic, bright limited palette, bold simplified face, playful and tactile',
  },
  'graffiti': {
    backdrop: 'a dark wall with spray bursts and slight paint splatter',
    medium:
      'graffiti spray paint: bold spray outlines, soft airbrushed color, bright coral, mint and blue, street art energy, simplified face',
  },
  'halftone': {
    backdrop: 'bold flat color blocks of cobalt, yellow or magenta',
    medium:
      'an offset print: visible halftone dots, bold flat color blocks, slight registration offset, high contrast, editorial poster feel',
  },
  'ink-wash': {
    backdrop: 'white paper with visible grain and a few small ink splashes',
    medium:
      'an ink and watercolor wash portrait: loose black ink linework, limited coral and teal washes, quick hand-drawn energy, contemporary editorial illustration',
  },
  'monotype': {
    backdrop: 'cream paper with soft wiped ink around the figure',
    medium:
      'a monotype print: painterly smudged ink, soft wiped textures, one-off print feel, limited palette of deep indigo, coral and cream, paper grain',
  },
  'oil-pastel': {
    backdrop: 'bold waxy color fields',
    medium:
      'a thick oil pastel impasto portrait: bold waxy strokes, visible texture, rich saturated colors, simplified facial shapes, handmade zine feel',
  },
  'painted-canvas': {
    backdrop: 'broad acrylic color fields on raw canvas',
    medium:
      'a hand-painted canvas portrait: visible acrylic brushstrokes, canvas weave texture, bold simplified face, warm editorial palette, handmade painterly feel',
  },
  'painted-leather': {
    backdrop: 'a piece of natural tan leather with slightly worn edges',
    fullBodyMedium:
      'a hand-painted figure: fine leather-like grain inside the paint, warm tan and cobalt colors, bold hand-painted lines, handmade craft feel',
    medium:
      'a portrait hand-painted on leather: visible leather grain, warm tan and cobalt paint, bold hand-painted lines, handmade craft feel',
  },
  'papier-mache': {
    backdrop: 'a plain warm cream studio backdrop with soft light',
    medium:
      'a papier-mache sculpture: rough paper pulp texture, matte handmade surface, visible fibers, bold simplified face, warm cream paper with cobalt blue painted accents',
  },
  'rubber-stamp': {
    backdrop: 'plain cream paper',
    fullBodyMedium:
      'a two-color rubber stamp print: deep blue and warm orange ink over a solid cream figure, every unprinted part of the face and clothes stays cream, hand-carved edges, slight misregistration, uneven ink pressure, bold simplified face',
    medium:
      'a two-color rubber stamp print: only deep blue and warm orange ink on cream paper, hand-carved edges, slight misregistration, uneven ink pressure, bold simplified face',
  },
  'tattoo-flash': {
    backdrop: 'plain cream paper, optionally with one or two tiny flash motifs',
    medium:
      'a tattoo flash illustration: bold black outlines, limited red, teal and cream fills, flat graphic shapes, slightly wobbly hand-drawn line, high contrast',
  },
};

const AVATAR_STYLE_SET = new Set<string>(AGENT_AVATAR_STYLES);

/**
 * True for presets whose avatar keeps its backdrop. The prompt asks for the
 * backdrop and the client skips the transparent cut-out on this one answer, so
 * the two can never disagree.
 */
export const isAgentAvatarStyle = (style?: string | null): style is AgentAvatarStyle =>
  !!style && AVATAR_STYLE_SET.has(style);
