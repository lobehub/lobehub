import type { A2uiSurfaceRecord } from '@lobehub/a2ui';
import { useEffect, useState } from 'react';

import { parseInlineSurface, readStreamingSurface } from './inlineSurface';

type Drawn = { errors: string[]; ok: false } | { ok: true; record: A2uiSurfaceRecord };

const loadValidator = () =>
  import('@lobehub/a2ui/validate').then((module) => module.validateSurface);

/** The record of a card, or its own source when the settled card can't be drawn. */
export const useDrawnSurface = (
  source: string,
  surfaceId: string,
  writing: boolean,
): { fallbackSource?: string; record?: A2uiSurfaceRecord } => {
  const [drawn, setDrawn] = useState<Drawn>();

  useEffect(() => {
    let cancelled = false;
    loadValidator().then((validateSurface) => {
      if (cancelled) return;
      if (writing) {
        for (const operations of readStreamingSurface(source, surfaceId)) {
          const result = validateSurface(operations);
          if (result.ok) return setDrawn(result);
        }
        return;
      }
      const operations = parseInlineSurface(source, { lenient: true, surfaceId });
      setDrawn(operations ? validateSurface(operations) : { errors: [], ok: false });
    });
    return () => {
      cancelled = true;
    };
  }, [source, writing, surfaceId]);

  if (!drawn) return {};
  return drawn.ok ? { record: drawn.record } : { fallbackSource: source };
};
