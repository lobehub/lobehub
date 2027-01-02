'use client';

import type { CSSProperties } from 'react';

import Sketch, { SketchBlock, SketchPart } from './index';

const lines = (widths: string[]) =>
  widths.map((width) => <SketchBlock height={12} key={width} width={width} />);

interface ArticleSketchProps {
  /** The insets of the text that takes over, so the title stays in place. */
  style?: CSSProperties;
  /** Off where the title is already on screen. */
  title?: boolean;
}

/** A page of prose: Markdown files, documents and text evidence. */
const ArticleSketch = ({ style, title = true }: ArticleSketchProps) => (
  <Sketch style={{ gap: 32, paddingBlock: 20, paddingInline: 24, ...style }}>
    {title && (
      <SketchPart step={0}>
        <SketchBlock height={24} width={'46%'} />
      </SketchPart>
    )}
    <SketchPart step={1}>{lines(['96%', '100%', '92%', '58%'])}</SketchPart>
    <SketchPart gap={16} step={2}>
      <SketchBlock height={16} width={'28%'} />
      {['72%', '64%', '80%'].map((width) => (
        <div key={width} style={{ alignItems: 'center', display: 'flex', gap: 12 }}>
          <SketchBlock height={6} radius={3} width={6} />
          <SketchBlock height={12} width={width} />
        </div>
      ))}
    </SketchPart>
    <SketchPart step={3}>
      <SketchBlock height={112} radius={8} />
    </SketchPart>
    <SketchPart step={4}>{lines(['98%', '94%', '100%', '42%'])}</SketchPart>
    <SketchPart gap={16} step={5}>
      <SketchBlock height={16} width={'34%'} />
      {lines(['95%', '88%', '66%'])}
    </SketchPart>
  </Sketch>
);

export default ArticleSketch;
