import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

/**
 * Inspector text style — ellipsis + secondary color + flex align
 */
export const inspectorTextStyles = stylex.create({
  root: {
    // Coordinate space for the shiny sweep: every shimmering span in the row
    // resolves its overlay against this box, so they read as one wave.
    '--shiny-origin': { 'default': null, '@supports (-webkit-mask-clip: text)': 'static' },
    'position': { 'default': null, '@supports (-webkit-mask-clip: text)': 'relative' },

    'overflow': 'hidden',
    'display': 'flex',
    'alignItems': 'center',

    'minWidth': 0,

    'color': cssVar.colorTextSecondary,
    'textOverflow': 'ellipsis',
    'whiteSpace': 'nowrap',
  },
});

/**
 * Shiny loading text, toned down to the secondary text color so a shimmering
 * label sits at the same visual weight as the static text next to it.
 *
 * This only sets the tone. The sweep itself is lobe-ui's `textStyles.shiny`
 * (layered classes plus the `lobe-text-shiny` marker its `::after` rule needs),
 * so always apply both:
 *
 *   <span {...sx(shinyTextStyles.shinyText, textStyles.shiny)} />
 *
 * The upstream rest color is a 28% mix of --shiny-color, which reads far weaker
 * than the static labels next to it. Pin the rest color to the neighbouring text
 * color and let the sweep peak at full colorText. A color from the element's own
 * styles wins over this one, so pass those after it.
 */
export const shinyTextStyles = stylex.create({
  shinyText: {
    '--shiny-color': cssVar.colorText,
    'color': cssVar.colorTextSecondary,
  },
});
