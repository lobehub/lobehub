'use client';

import Sketch from '@/components/Skeleton/Sketch';
import FlowArt from '@/features/Artboard/Board/FlowArt';

/** The Flow tab before its canvas is in. */
const FlowSketch = () => (
  <Sketch style={{ alignItems: 'center', height: 480, padding: '48px 8%' }}>
    <FlowArt />
  </Sketch>
);

export default FlowSketch;
