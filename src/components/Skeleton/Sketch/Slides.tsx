'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import Sketch, { SketchBlock } from './index';
import SlidePages, { PAGE_MS } from './SlidePages';

const styles = stylex.create({
  footer: {
    alignItems: 'center',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '1px',
    display: 'flex',
    flex: 'none',
    gap: '4px',
    height: '56px',
    overflow: 'hidden',
    paddingInline: '8px',
  },
  stage: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    backgroundColor: cssVar.colorBgLayout,
    flex: '1',
    minHeight: 0,
    overflow: 'hidden',
  },
  thumb: {
    backgroundColor: cssVar.colorBgElevated,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '4px',
    borderStyle: 'solid',
    borderWidth: '1px',
    boxSizing: 'border-box',
    display: 'flex',
    flex: 'none',
    flexDirection: 'column',
    gap: '4px',
    height: '43px',
    justifyContent: 'center',
    paddingInline: '8px',
    width: '76px',
  },
});

/** A deck: slides lay themselves out where the real ones land, over the slide strip. */
const SlidesSketch = () => (
  <Sketch>
    {(shift) => (
      <>
        <div {...stylex.props(styles.stage)}>
          <SlidePages shift={shift} />
          {/* A tall panel has room for the next slide, one page ahead. */}
          <SlidePages shift={shift + PAGE_MS} />
        </div>
        <div {...stylex.props(styles.footer)}>
          {['64%', '48%', '72%', '40%'].map((width) => (
            <div key={width} {...stylex.props(styles.thumb)}>
              <SketchBlock height={5} width={width} />
              <SketchBlock height={3} width={'86%'} />
            </div>
          ))}
          <span style={{ flex: 1 }} />
          <SketchBlock height={12} width={88} />
          <SketchBlock height={22} radius={6} style={{ marginInlineStart: 8 }} width={112} />
        </div>
      </>
    )}
  </Sketch>
);

export default SlidesSketch;
