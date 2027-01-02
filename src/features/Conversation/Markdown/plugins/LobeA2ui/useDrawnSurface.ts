import type { A2uiSurfaceRecord } from '@lobehub/a2ui';
import type { validateSurface } from '@lobehub/a2ui/validate';
import { useEffect, useState } from 'react';

import { parseInlineSurface, readStreamingSurface } from './inlineSurface';
import { dropRepeatedChildren, type SurfaceWords, surfaceWords } from './repairSurface';

export type DrawnSurface =
  { ok: false; words: SurfaceWords } | { ok: true; record: A2uiSurfaceRecord; repaired?: boolean };

type ValidateSurface = typeof validateSurface;

const loadValidator = () =>
  import('@lobehub/a2ui/validate').then((module) => module.validateSurface);

const drawWhole = (validate: ValidateSurface, source: string, surfaceId: string): DrawnSurface => {
  const operations = parseInlineSurface(source, { lenient: true, surfaceId });
  if (!operations) return { ok: false, words: {} };
  const result = validate(operations);
  if (result.ok) return result;
  const repaired = dropRepeatedChildren(operations);
  const redrawn = repaired && validate(repaired);
  return redrawn?.ok
    ? { ...redrawn, repaired: true }
    : { ok: false, words: surfaceWords(operations) };
};

/**
 * The card an `a2ui` block forms: drawn, drawn after dropping parts it lists twice, or only its
 * words when it can't be drawn. Undefined until something is known.
 *
 * Only a settled block is judged: a half-written one is wrong until its last line.
 */
export const useDrawnSurface = (
  source: string,
  surfaceId: string,
  writing: boolean,
): DrawnSurface | undefined => {
  const [drawn, setDrawn] = useState<DrawnSurface>();

  useEffect(() => {
    let cancelled = false;
    loadValidator().then((validate) => {
      if (cancelled) return;
      if (writing) {
        for (const operations of readStreamingSurface(source, surfaceId)) {
          const result = validate(operations);
          if (result.ok) return setDrawn(result);
        }
        return;
      }
      setDrawn(drawWhole(validate, source, surfaceId));
    });
    return () => {
      cancelled = true;
    };
  }, [source, writing, surfaceId]);

  if (!writing || !drawn) return drawn;
  return drawn.ok ? { ok: true, record: drawn.record } : undefined;
};
