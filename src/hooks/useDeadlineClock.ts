import { useEffect, useState } from 'react';

/** Wake when the next deadline passes, including deadlines beyond the browser timer limit. */
export const useDeadlineClock = (deadlines: readonly (number | undefined)[]): number => {
  const [now, setNow] = useState(() => Date.now());

  let next: number | undefined;
  for (const deadline of deadlines) {
    if (deadline !== undefined && deadline > now && (next === undefined || deadline < next)) {
      next = deadline;
    }
  }

  useEffect(() => {
    if (next === undefined) return;
    // Long deadlines need several timers. An early timer must still advance to its scheduled wake.
    const current = Date.now();
    const wakeAt = Math.min(next, current + 2_147_483_647);
    const id = setTimeout(
      () => setNow(Math.max(Date.now(), wakeAt)),
      Math.max(0, wakeAt - current),
    );
    return () => clearTimeout(id);
  }, [next, now]);

  return now;
};
