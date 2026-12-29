'use client';

import Sketch, { SketchBlock, SketchPart } from './index';

/** A web page: its navigation, a headline with a picture, then a row of cards. */
const WebPageSketch = () => (
  <Sketch style={{ gap: 48, paddingBlock: 20, paddingInline: 32 }}>
    <SketchPart step={0} style={{ alignItems: 'center', flexDirection: 'row', gap: 20 }}>
      <SketchBlock height={18} width={72} />
      <span style={{ flex: 1 }} />
      <SketchBlock height={10} width={48} />
      <SketchBlock height={10} width={40} />
      <SketchBlock height={26} radius={13} width={76} />
    </SketchPart>
    <div style={{ alignItems: 'center', display: 'flex', gap: 32 }}>
      <SketchPart gap={14} step={1} style={{ flex: 1 }}>
        <SketchBlock height={28} width={'92%'} />
        <SketchBlock height={28} width={'64%'} />
        <SketchBlock height={10} style={{ marginBlockStart: 6 }} width={'84%'} />
        <SketchBlock height={10} width={'70%'} />
        <SketchBlock height={32} radius={16} style={{ marginBlockStart: 10 }} width={104} />
      </SketchPart>
      <SketchPart step={2} style={{ flex: 1 }}>
        <SketchBlock height={196} radius={10} />
      </SketchPart>
    </div>
    <div style={{ display: 'flex', gap: 20 }}>
      {[3, 4, 5].map((step) => (
        <SketchPart key={step} step={step} style={{ flex: 1 }}>
          <SketchBlock height={96} radius={8} />
          <SketchBlock height={12} width={'70%'} />
          <SketchBlock height={8} width={'94%'} />
          <SketchBlock height={8} width={'58%'} />
        </SketchPart>
      ))}
    </div>
    <SketchPart step={6}>
      <SketchBlock height={18} width={'36%'} />
      <SketchBlock height={10} width={'96%'} />
      <SketchBlock height={10} width={'88%'} />
    </SketchPart>
  </Sketch>
);

export default WebPageSketch;
