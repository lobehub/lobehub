// Keep background IPC and timers live. On X11 a covered window can still be "visible".
export const setupBackgroundAnimations = () => {
  const paused = new WeakSet<Animation>();

  const pauseLoops = (animations: Animation[]) => {
    for (const animation of animations) {
      if (
        animation instanceof CSSAnimation &&
        animation.playState === 'running' &&
        animation.effect?.getTiming().iterations === Infinity
      ) {
        animation.pause();
        paused.add(animation);
      }
    }
  };

  window.addEventListener('blur', () => {
    if (!document.hasFocus()) pauseLoops(document.getAnimations());
  });
  document.addEventListener('animationstart', (event) => {
    if (!document.hasFocus() && event.target instanceof Element) {
      pauseLoops(event.target.getAnimations({ subtree: true }));
    }
  });
  window.addEventListener('focus', () => {
    for (const animation of document.getAnimations()) {
      if (paused.delete(animation) && animation.playState === 'paused') animation.play();
    }
  });
};
