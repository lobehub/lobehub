// oxlint-disable-next-line stylex-migration/no-emotion-styles -- @xyflow/react edges, edge labels, attribution and control buttons take no className
import { createStaticStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { MUTED_EDGE_OPACITY, MUTED_EDGE_OPACITY_DARK } from './mainline';

/** The exploration map's canvas and its fullscreen chrome. */
export const canvasStyles = stylex.create({
  canvas: {
    position: 'relative',
    width: '100%',
    height: '560px',
  },
  full: {
    height: '100%',
  },
  /* Fullscreen chrome floats over the canvas in two corner cards instead of a
     full-width bar, so a node panned to the top edge is never hidden behind an
     opaque header strip. */
  float: {
    position: 'absolute',
    zIndex: 1,
    insetBlockStart: '16px',
    display: 'flex',
    gap: '12px',
    alignItems: 'center',
    paddingBlock: '8px',
    paddingInline: '14px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowTertiary,
  },
  navigation: {
    maxWidth: 'calc(100% - 32px)',
    paddingBlock: '8px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowTertiary,
  },
  floatRight: {
    insetInlineEnd: '16px',
  },
  overlay: {
    position: 'fixed',
    zIndex: 1000,
    inset: 0,
    display: 'flex',
    flexDirection: 'row',
    backgroundColor: cssVar.colorBgLayout,
    backgroundImage: 'none',
  },
  /* The corner cards anchor to the canvas area, not the whole overlay, so the
     portal panel opening on the right never slides under them. */
  overlayMain: {
    position: 'relative',
    flex: '1',
    minWidth: 0,
    height: '100%',
  },
});

/** React Flow's own DOM under the canvas, which no prop reaches. */
export const canvasFallback = createStaticStyles(({ css, cssVar }) => ({
  canvas: css`
    .react-flow__attribution {
      display: none;
    }

    .react-flow__edge-path {
      stroke: ${cssVar.colorBorder};
      stroke-width: 1.25;
    }

    /* Provenance links can cross cards, but must not intercept their actions. */
    .react-flow__edge,
    .react-flow__edge * {
      pointer-events: none;
    }

    .react-flow__edge.goal-dep .react-flow__edge-path {
      stroke-dasharray: 5 4;
    }

    /* A chapter map's detours: the line into a stray card reads in the same
       orange dash as the card's own frame. */
    .react-flow__edge.goal-detour .react-flow__edge-path {
      stroke: ${cssVar.colorWarning};
      stroke-dasharray: 6 4;
      stroke-width: 1.75;
    }

    .react-flow__edge.goal-muted:not(.goal-hot) {
      opacity: ${MUTED_EDGE_OPACITY};
    }

    .react-flow__edge.goal-hot .react-flow__edge-path {
      stroke: ${cssVar.colorPrimary};
      stroke-width: 1.75;
    }

    /* Off-mainline lines keep their step-back on the light canvas. On the dark
       one that same border token at a third opacity turns into background, so
       the line is lifted just enough to read; the mainline's lines stay at full
       strength either way, so the hierarchy is not flattened. These
       dark-theme overrides carry higher specificity, so they sit last to keep
       the cascade ascending. */
    html[data-theme='dark'] & .react-flow__edge.goal-muted:not(.goal-hot) {
      opacity: ${MUTED_EDGE_OPACITY_DARK};
    }

    html[data-theme='dark'] & .react-flow__edge.goal-muted:not(.goal-hot) .react-flow__edge-path {
      stroke: ${cssVar.colorTextQuaternary};
    }

    /* The mainline is carried by its cards' ring; its lines stay ordinary, at
       full strength while the rest steps back. On the dark canvas they take the
       same lifted token as the muted lines so they never read fainter. */
    html[data-theme='dark']
      &
      .react-flow__edge.goal-mainline:not(.goal-hot)
      .react-flow__edge-path {
      stroke: ${cssVar.colorTextQuaternary};
    }

    .react-flow__edge-textbg {
      fill: ${cssVar.colorBgLayout};
    }

    .react-flow__edge-text {
      font-size: 10px;
      fill: ${cssVar.colorTextTertiary};
    }

    .react-flow__controls-button {
      border-color: ${cssVar.colorBorderSecondary};
      background: ${cssVar.colorBgContainer};
      fill: ${cssVar.colorTextSecondary};

      &:hover {
        background: ${cssVar.colorFillTertiary};
      }
    }
  `,
}));
