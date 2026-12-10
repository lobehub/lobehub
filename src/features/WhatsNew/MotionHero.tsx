'use client';

import { animate, useMotionValue, useReducedMotion } from 'motion/react';
import { memo, useEffect } from 'react';

<<<<<<< HEAD
import type { WhatsNewMotionComponent } from './types';
=======
import type { WhatsNewItem } from './types';
>>>>>>> origin/main

const SPRING = { damping: 22, stiffness: 140, type: 'spring' } as const;
const LOOP_DELAY = 600;
const LOOP_INTERVAL = 2600;

interface MotionHeroProps {
  follow?: boolean;
<<<<<<< HEAD
  Motion: WhatsNewMotionComponent;
=======
  Motion: WhatsNewItem['Motion'];
>>>>>>> origin/main
}

const MotionHero = memo<MotionHeroProps>(({ follow, Motion }) => {
  const progress = useMotionValue(0);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (follow !== undefined) {
      const controls = animate(progress, follow ? 1 : 0, SPRING);
      return () => controls.stop();
    }
    if (reduceMotion) {
      progress.set(1);
      return;
    }

    let target = 1;
    let controls: ReturnType<typeof animate> | undefined;
    const step = () => {
      controls = animate(progress, target, SPRING);
      target = 1 - target;
    };
    const first = setTimeout(step, LOOP_DELAY);
    const loop = setInterval(step, LOOP_INTERVAL);

    return () => {
      clearTimeout(first);
      clearInterval(loop);
      controls?.stop();
    };
  }, [follow, progress, reduceMotion]);

  return <Motion progress={progress} />;
});

MotionHero.displayName = 'WhatsNewMotionHero';

export default MotionHero;
