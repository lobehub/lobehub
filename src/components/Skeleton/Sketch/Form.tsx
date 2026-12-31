'use client';

import type { CSSProperties } from 'react';

import Sketch, { SketchBlock, SketchPart } from './index';

const LABELS = [72, 96, 56];

interface FormSketchProps {
  fields?: number;
  style?: CSSProperties;
}

/** A form: each field a label over its input. Only as tall as its fields. */
const FormSketch = ({ fields = 3, style }: FormSketchProps) => (
  <Sketch style={{ flex: 'none', gap: 20, height: 'auto', ...style }}>
    {Array.from({ length: fields }, (_, index) => (
      <SketchPart gap={8} key={index} step={index}>
        <SketchBlock height={14} width={LABELS[index % LABELS.length]} />
        <SketchBlock height={36} radius={8} />
      </SketchPart>
    ))}
  </Sketch>
);

export default FormSketch;
