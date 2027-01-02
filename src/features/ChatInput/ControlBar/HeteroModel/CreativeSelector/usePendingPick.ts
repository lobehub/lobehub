import { useEffect, useRef, useState } from 'react';

/** A pick the host has not echoed back by then is treated as lost. */
const PENDING_TIMEOUT_MS = 4000;

/**
 * A value the user changes faster than the host can save it (the speed spark).
 * The shown value follows every pick at once; the host is written once the
 * picks pause; echoes of older writes are ignored until the last pick comes
 * back, so a late reply never pulls the control back to a value already left.
 */
export const usePendingPick = (current: string, onPick: (value: string) => void, delay: number) => {
  const [pending, setPending] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The last value sent to the host and not yet echoed back.
  const inFlight = useRef<string>(undefined);
  const latest = useRef({ current, onPick });
  latest.current = { current, onPick };

  useEffect(() => {
    if (current === inFlight.current) inFlight.current = undefined;
    if (pending === undefined) return;
    if (current === pending && !inFlight.current) return setPending(undefined);
    const expire = setTimeout(() => {
      inFlight.current = undefined;
      setPending(undefined);
    }, PENDING_TIMEOUT_MS);
    return () => clearTimeout(expire);
  }, [current, pending]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const pick = (value: string) => {
    setPending(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      // Back where the host already is, with nothing in flight: nothing to write.
      if (value === latest.current.current && !inFlight.current) return setPending(undefined);
      inFlight.current = value;
      latest.current.onPick(value);
    }, delay);
  };

  return { pick, value: pending ?? current };
};
