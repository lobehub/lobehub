import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

import { SKILL_PARAM } from './paths';

/**
 * Which skill the panel shows, in the address: a link to a skill opens it, and a click on
 * the one that is open closes it.
 */
export const usePanel = () => {
  const [params, setParams] = useSearchParams();
  const current = params.get(SKILL_PARAM);

  const show = useCallback(
    (key: string | null) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (key) next.set(SKILL_PARAM, key);
          else next.delete(SKILL_PARAM);
          return next;
        },
        // Browsing skills is not a trail to walk back through.
        { replace: true },
      ),
    [setParams],
  );

  return {
    close: () => show(null),
    current,
    show,
    toggle: (key: string) => show(key === current ? null : key),
  };
};
