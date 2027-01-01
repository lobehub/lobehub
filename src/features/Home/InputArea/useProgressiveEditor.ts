import { type ComponentType, startTransition, useCallback, useEffect, useState } from 'react';

import { type HomeEditorInputProps } from './EditorInput';

export type HomeEditorInputComponent = ComponentType<HomeEditorInputProps>;
export type HomeEditorInputLoader = () => Promise<{ default: HomeEditorInputComponent }>;

export const loadHomeEditorInput: HomeEditorInputLoader = () => import('./EditorInput');

export const useProgressiveEditor = (
  loadEditorInput: HomeEditorInputLoader = loadHomeEditorInput,
) => {
  const [EditorInput, setEditorInput] = useState<HomeEditorInputComponent>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [isComposing, setIsComposing] = useState(false);

  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((previous) => previous + 1);
  }, []);

  useEffect(() => {
    let active = true;

    void loadEditorInput()
      .then(({ default: LoadedEditorInput }) => {
        if (!active) return;

        startTransition(() => {
          setEditorInput(() => LoadedEditorInput);
        });
      })
      .catch((error) => {
        if (!active) return;
        setFailed(true);
        console.error('[HomeInput] Failed to load the rich editor:', error);
      });

    return () => {
      active = false;
    };
  }, [loadEditorInput, attempt]);

  return {
    EditorInput,
    canRenderEditor: Boolean(EditorInput) && !isComposing,
    endComposition: () => setIsComposing(false),
    retry: failed ? retry : undefined,
    startComposition: () => setIsComposing(true),
  };
};
