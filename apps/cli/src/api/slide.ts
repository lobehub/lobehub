import { channelRunOperationId } from '../commands/goal/reads';
import { type AnyProcedure, isMissingChannelProcedure } from './channel';
import { getTrpcClient } from './client';

/** One change of a deck; `lh slide guide` prints what each `op` takes. */
export type SlideEdit = { op: string } & Record<string, unknown>;

/** What `lh slide create --from` reads; `lh slide guide` prints its fields. */
export type SlideDeckInput = { title: string } & Record<string, unknown>;

export interface SlideSummary {
  fileId: string;
  title: string;
  updatedAt: string;
  version: number;
}

export interface SlideWriteResult {
  /** Whether the server looked the result over for `notices`. */
  checked?: boolean;
  /** Whether further changes still go into this version. */
  draft?: boolean;
  fileId: string;
  /** Refs of what the caller named. */
  names?: { name: string; ref: string }[];
  newSlides?: string[];
  /** What probably looks wrong. */
  notices?: string[];
  slideCount?: number;
  title: string;
  version: number;
}

export interface SlideReading {
  fileId: string;
  outline: string;
  title: string;
  version: number;
}

export interface SlideView {
  fileId: string;
  images: { slide: number; url: string }[];
  slideCount: number;
  title: string;
  version: number;
}

export interface SlideDeck {
  canEdit: boolean;
  fileId: string;
  name: string;
  url: string;
  version: number;
}

export interface SlideApi {
  create: (input: { deck: SlideDeckInput }) => Promise<SlideWriteResult>;
  edit: (input: {
    draft?: boolean;
    edits: SlideEdit[];
    fileId: string;
  }) => Promise<SlideWriteResult>;
  /** Ends the draft: the next change makes a new version. */
  finish: (input: { fileId: string }) => Promise<SlideSummary>;
  get: (input: { fileId: string }) => Promise<SlideDeck>;
  guide: () => Promise<{ text: string }>;
  list: () => Promise<SlideSummary[]>;
  /** Makes an uploaded .pptx a deck. */
  open: (input: { fileId: string }) => Promise<SlideSummary>;
  read: (input: { fileId: string; slides?: number[] }) => Promise<SlideReading>;
  view: (input: { fileId: string; slides?: number[] }) => Promise<SlideView>;
}

export const SLIDES_NOT_ENABLED_MESSAGE =
  'This server has no slides editing, or a version of it that this lh does not know.';

/**
 * The deck procedures of a server. They are not part of every server, so the client does not know
 * their types. A run token names its own run; a person's login names it by `operationId`.
 */
export const getSlideApi = async (): Promise<SlideApi> => {
  const client = await getTrpcClient();
  const { cli } = (
    client as unknown as {
      fileEditor: { slides: { cli: Record<keyof SlideApi, AnyProcedure> } };
    }
  ).fileEditor.slides;
  const operationId = channelRunOperationId();
  const inRun = (input: object = {}) => ({ ...input, ...(operationId && { operationId }) });

  const call = async <T>(request: Promise<unknown>): Promise<T> => {
    try {
      return (await request) as T;
    } catch (error) {
      if (!isMissingChannelProcedure(error)) throw error;
      throw new Error(SLIDES_NOT_ENABLED_MESSAGE, { cause: error });
    }
  };

  return {
    create: (input) => call(cli.create.mutate(inRun(input))),
    edit: (input) => call(cli.edit.mutate(inRun(input))),
    finish: (input) => call(cli.finish.mutate(inRun(input))),
    get: (input) => call(cli.get.query(inRun(input))),
    guide: () => call(cli.guide.query(undefined)),
    list: () => call(cli.list.query(inRun())),
    open: (input) => call(cli.open.mutate(inRun(input))),
    read: (input) => call(cli.read.query(inRun(input))),
    view: (input) => call(cli.view.mutate(inRun(input))),
  };
};
