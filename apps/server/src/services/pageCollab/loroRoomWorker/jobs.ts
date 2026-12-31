// The Loro room work that runs on a disposable worker thread (`./worker.ts`), or under
// `withHeadlessEditorLock` on the request thread when no worker is available. loro-crdt keeps its
// WebAssembly memory for the life of the thread that grew it: a seed or a projection of a long
// page grows it by the size of the page several times over, and a request thread would keep that
// forever. Keep the imports to editor and Loro code: the worker bundles this module and must not
// pull in database or auth code.
import { threadId } from 'node:worker_threads';

import type { SerializedEditor } from '../editorData';
import { openLoroPageFork, projectLoroPageState } from '../loroFork';

/** One Loro room job, as it crosses the thread boundary. */
export type LoroRoomJob =
  | {
      /** The page body the room starts from. */
      editorData: SerializedEditor;
      kind: 'loroSeed';
      title?: string | null;
    }
  | { kind: 'loroProject'; state: Uint8Array };

export interface LoroRoomJobResults {
  loroProject: {
    editorData: unknown;
    /** Read only for an empty projection, the one case that needs it; `false` otherwise. */
    erasedBody: boolean;
    lostBlocks: boolean;
    markdown: string;
    /** The thread the job ran on (`0`: the request thread). */
    threadId: number;
    title?: string;
    version: Uint8Array;
  };
  loroSeed: {
    /** The thread the job ran on (`0`: the request thread). */
    threadId: number;
    /** The room's first state: a shallow snapshot. */
    update: Uint8Array;
  };
}

export type LoroRoomJobResult<K extends LoroRoomJob['kind']> = LoroRoomJobResults[K];

const buildSeed = async (editorData: SerializedEditor, title?: string | null) => {
  const seed = await openLoroPageFork(undefined, editorData);
  try {
    if (title) seed.setTitle(title);
    return { threadId, update: seed.encodeSeed() };
  } finally {
    seed.destroy();
  }
};

const project = async (state: Uint8Array) => {
  const { erasedBody, ...projected } = await projectLoroPageState(state);
  return {
    editorData: projected.editorData,
    // Reading the whole history is costly: only a projection with no text needs it.
    erasedBody: projected.markdown.trim() ? false : erasedBody(),
    lostBlocks: projected.lostBlocks,
    markdown: projected.markdown,
    threadId,
    title: projected.title,
    version: projected.version,
  };
};

/**
 * Runs one job in this thread. Not serialized: the caller owns the process-global editor state
 * (a worker runs one job and exits; the request thread holds `withHeadlessEditorLock`).
 */
export const runLoroRoomJobHere = async (
  job: LoroRoomJob,
): Promise<LoroRoomJobResults[LoroRoomJob['kind']]> => {
  switch (job.kind) {
    case 'loroSeed': {
      return buildSeed(job.editorData, job.title);
    }
    case 'loroProject': {
      return project(job.state);
    }
  }
};
