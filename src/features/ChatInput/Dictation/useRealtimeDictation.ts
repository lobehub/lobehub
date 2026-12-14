'use client';

import type { IEditor } from '@lobehub/editor';
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { BrowserAudioWorkletCapture, requestDictationMicrophone } from './audio';
import { RealtimeDictationClient } from './client';
import { LexicalDictationEditor } from './editor';
import { polishDictation } from './polishService';
import { createRealtimeAsrSession } from './service';

const createSocket = (url: string) => new WebSocket(url);
const FALLBACK_SNAPSHOT = { retryable: false, status: 'idle' as const };
const getFallbackSnapshot = () => FALLBACK_SNAPSHOT;
const subscribeFallback = () => () => undefined;

export const useRealtimeDictation = (editor?: IEditor) => {
  const polishRef = useRef<AbortController | undefined>(undefined);
  const client = useMemo(() => {
    if (!editor) return;
    const dictationEditor = new LexicalDictationEditor(editor);
    // Repunctuate a finished dictation in the background. The swap only lands
    // if the text is still exactly as dictated, and stays one undo step away.
    const polish = (text: string) => {
      polishRef.current?.abort();
      const abortController = new AbortController();
      polishRef.current = abortController;
      void polishDictation(text, abortController)
        .then((polished) => {
          if (polished && !abortController.signal.aborted) {
            dictationEditor.replaceFinalized(text, polished);
          }
        })
        .catch(() => undefined);
    };
    return new RealtimeDictationClient({
      createCapture: BrowserAudioWorkletCapture.create,
      createSession: createRealtimeAsrSession,
      createWebSocket: createSocket,
      editor: dictationEditor,
      onCompleted: polish,
      requestMicrophone: requestDictationMicrophone,
    });
  }, [editor]);

  const snapshot = useSyncExternalStore(
    client?.subscribe ?? subscribeFallback,
    client?.getSnapshot ?? getFallbackSnapshot,
    client?.getSnapshot ?? getFallbackSnapshot,
  );

  useEffect(
    () => () => {
      polishRef.current?.abort();
      void client?.dispose();
    },
    [client],
  );

  // A new dictation supersedes any polish still in flight.
  useEffect(() => {
    if (snapshot.status !== 'idle') polishRef.current?.abort();
  }, [snapshot.status]);

  return { client, ...snapshot };
};
