'use client';

import Sketch, { SketchBlock, SketchPart } from '@/components/Skeleton/Sketch';

const COMMENTS = [
  { lines: ['94%', '58%'], name: 88 },
  { lines: ['42%'], name: 64 },
  { lines: ['98%', '86%', '34%'], name: 104 },
];

/** A few people talking: a face and a name, then what they said on the feed's own indent. */
const CommentsSketch = () => (
  <Sketch style={{ flex: 'none', gap: 20, height: 'auto', paddingBlock: 10 }}>
    {COMMENTS.map(({ lines, name }, step) => (
      <SketchPart gap={10} key={name} step={step}>
        <div style={{ alignItems: 'center', display: 'flex', gap: 8 }}>
          <SketchBlock height={20} radius={10} width={20} />
          <SketchBlock height={12} width={name} />
          <SketchBlock height={8} width={48} />
        </div>
        {lines.map((width) => (
          <div key={width} style={{ paddingInlineStart: 28 }}>
            <SketchBlock height={12} width={width} />
          </div>
        ))}
      </SketchPart>
    ))}
  </Sketch>
);

export default CommentsSketch;
