import * as stylex from '@stylexjs/stylex';

const styles = stylex.create({
  dust: {
    position: 'absolute',
    insetInlineStart: 0,
    top: 0,
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
  },
});

const DURATION = 300;

// Seed particles from the visible text and icons, not the space between
// them. A single small canvas keeps the effect independent of message size.
export const dissolveQueueRow = async (row: HTMLElement) => {
  if (!row.isConnected || !row.animate || !row.clientWidth) return;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const bounds = row.getBoundingClientRect();
  canvas.className = stylex.props(styles.dust).className ?? '';
  canvas.width = row.clientWidth;
  canvas.height = row.clientHeight;
  canvas.setAttribute('aria-hidden', 'true');
  const parts = Array.from(row.children);
  const particles = parts.flatMap((part) => {
    if (!part.textContent && !part.querySelector('svg, img') && !part.matches('svg')) return [];
    const rect = part.getBoundingClientRect();
    const count = Math.min(90, Math.ceil(rect.width / 3));
    return Array.from({ length: count }, () => ({
      dx: (Math.random() - 0.3) * 26,
      dy: (Math.random() - 0.72) * 30,
      size: 1 + Math.random() * 1.8,
      x: rect.left - bounds.left + Math.random() * rect.width,
      y: canvas.height / 2 + (Math.random() - 0.5) * 11,
    }));
  });

  ctx.fillStyle = getComputedStyle(row).color;
  row.append(canvas);
  // The row is already gone from the queue. Keep its contents transparent
  // until React unmounts the visual slot, including a delayed commit.
  for (const part of parts) {
    part.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' });
  }

  try {
    await new Promise<void>((resolve) => {
      const start = performance.now();
      const draw = (now: number) => {
        const t = Math.max(0, (now - start) / DURATION);
        if (t >= 1 || !row.isConnected) {
          resolve();
          return;
        }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.globalAlpha = Math.min(t * 4, 1 - t);
        for (const { dx, dy, size, x, y } of particles) {
          ctx.fillRect(x + dx * t, y + dy * t, size, size);
        }
        requestAnimationFrame(draw);
      };
      requestAnimationFrame(draw);
    });
  } finally {
    canvas.remove();
  }
};
