import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

const READING_PARAM = 'reading';

/** Address of the same full page, opened for reading. */
export const withReadingView = (path: string): string => `${path}?${READING_PARAM}=1`;

/**
 * Whether the address opens the full page for reading, and the switch to editing. Without the
 * parameter a page is edited straight away, as every other link to it expects.
 */
export const useReadingView = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const startEditing = useCallback(
    () =>
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete(READING_PARAM);
          return next;
        },
        // Going back leaves the page instead of returning to its reading view.
        { replace: true },
      ),
    [setSearchParams],
  );

  return { reading: searchParams.get(READING_PARAM) === '1', startEditing };
};
