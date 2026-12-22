import type { BuiltinServerRuntimeOutput, SlidesProposal } from '@lobechat/types';

import type {
  CreateSlidesParams,
  EditSlidesParams,
  ReadSlidesParams,
  SlideChange,
  SlidesSummary,
  SlidesToolErrorCode,
  SlidesToolErrorState,
  SlidesWriteState,
} from '../types';
import { MAX_SLIDE_EDITS, MAX_SLIDE_ITEMS, MAX_SLIDES, SlidesApiName } from '../types';

/** A refusal worded for the model; anything else is reported without details. */
export class SlidesToolError extends Error {
  constructor(
    readonly code: SlidesToolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SlidesToolError';
  }
}

export interface SlidesDeckReading {
  fileId: string;
  outline: string;
  proposals: SlidesProposal[];
  title: string;
  version: number;
}

export interface SlidesWriteOutcome {
  changes: SlideChange[];
  fileId: string;
  /** Set when the edits wait for the user; otherwise they are saved. */
  proposalId?: string;
  slideCount: number;
  title: string;
  version: number;
}

/** The server's deck access for the running agent; the run is bound by the server. */
export interface SlidesToolService {
  create: (params: CreateSlidesParams) => Promise<SlidesWriteOutcome>;
  edit: (params: EditSlidesParams) => Promise<SlidesWriteOutcome>;
  list: () => Promise<SlidesSummary[]>;
  read: (params: ReadSlidesParams) => Promise<SlidesDeckReading>;
}

const describeProposals = (proposals: SlidesProposal[]) => {
  const pending = proposals.filter(({ status }) => status === 'pending');
  const rejected = proposals.filter(({ status }) => status === 'rejected').slice(-5);
  return [
    pending.length > 0 &&
      `Waiting for the user (not in the text above):\n${pending.map(({ summary }) => `- ${summary}`).join('\n')}`,
    rejected.length > 0 &&
      `Recently rejected by the user:\n${rejected.map(({ summary }) => `- ${summary}`).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
};

export class SlidesExecutionRuntime {
  constructor(private readonly service: SlidesToolService) {}

  createSlides = (params: CreateSlidesParams) =>
    this.run(SlidesApiName.createSlides, async () => {
      if (!params?.title?.trim())
        throw new SlidesToolError('invalid_input', '`title` is required.');
      if (!params.slides?.length)
        throw new SlidesToolError('invalid_input', '`slides` needs at least one slide.');
      // The schema says so too, but nothing holds a model to it, and laying out
      // slides blocks the server.
      if (params.slides.length > MAX_SLIDES)
        throw new SlidesToolError(
          'invalid_input',
          `A deck starts with at most ${MAX_SLIDES} slides. Create it, then add the rest with editSlides.`,
        );
      const crowded = params.slides.findIndex(
        ({ items }) => (items?.length ?? 0) > MAX_SLIDE_ITEMS,
      );
      if (crowded >= 0)
        throw new SlidesToolError(
          'invalid_input',
          `Slide ${crowded + 1} has more than ${MAX_SLIDE_ITEMS} items. Split it into two slides.`,
        );
      const deck = await this.service.create(params);
      const state: SlidesWriteState = {
        applied: true,
        fileId: deck.fileId,
        slideCount: deck.slideCount,
        title: deck.title,
        version: deck.version,
      };
      return {
        content: `Created "${deck.title}" with ${deck.slideCount} slides, fileId ${deck.fileId}. The user sees it as a card under your reply and can edit it there. Call readSlides before changing it.`,
        state,
      };
    });

  readSlides = (params: ReadSlidesParams) =>
    this.run(SlidesApiName.readSlides, async () => {
      if (!params?.fileId) throw new SlidesToolError('invalid_input', '`fileId` is required.');
      const deck = await this.service.read(params);
      return {
        content: [
          `"${deck.title}", version ${deck.version}, fileId ${deck.fileId}`,
          deck.outline,
          describeProposals(deck.proposals),
        ]
          .filter(Boolean)
          .join('\n\n'),
        state: { fileId: deck.fileId, title: deck.title, version: deck.version },
      };
    });

  editSlides = (params: EditSlidesParams) =>
    this.run(SlidesApiName.editSlides, async () => {
      if (!params?.fileId) throw new SlidesToolError('invalid_input', '`fileId` is required.');
      if (!params.summary?.trim())
        throw new SlidesToolError('invalid_input', '`summary` is required.');
      if (!params.edits?.length)
        throw new SlidesToolError('invalid_input', '`edits` needs at least one edit.');
      if (params.edits.length > MAX_SLIDE_EDITS)
        throw new SlidesToolError(
          'invalid_input',
          `Send at most ${MAX_SLIDE_EDITS} edits in one call.`,
        );
      const outcome = await this.service.edit(params);
      const state: SlidesWriteState = {
        applied: !outcome.proposalId,
        changes: outcome.changes,
        fileId: outcome.fileId,
        proposalId: outcome.proposalId,
        slideCount: outcome.slideCount,
        summary: params.summary,
        title: outcome.title,
        version: outcome.version,
      };
      return {
        content: outcome.proposalId
          ? `Proposed ${outcome.changes.length} change(s) to "${outcome.title}". The file is unchanged until the user accepts them in the slides editor.`
          : `Saved ${outcome.changes.length} change(s) to "${outcome.title}" as version ${outcome.version}, fileId ${outcome.fileId}.`,
        state,
      };
    });

  listSlides = () =>
    this.run(SlidesApiName.listSlides, async () => {
      const decks = await this.service.list();
      return {
        content:
          decks.length === 0
            ? 'No decks yet.'
            : decks
                .map(
                  (deck) =>
                    `- ${deck.fileId}: "${deck.title}", version ${deck.version}, updated ${deck.updatedAt}`,
                )
                .join('\n'),
        state: { decks },
      };
    });

  private async run(
    apiName: string,
    action: () => Promise<{ content: string; state: unknown }>,
  ): Promise<BuiltinServerRuntimeOutput> {
    try {
      const { content, state } = await action();
      return { content, state, success: true };
    } catch (error) {
      const known = error instanceof SlidesToolError;
      if (!known) console.error(`[lobe-slides] ${apiName} failed:`, error);
      const code = known ? error.code : 'unknown';
      const message = known ? error.message : `${apiName} failed. Try again later.`;
      const state: SlidesToolErrorState = { error: { code, message } };
      return { content: message, error: { message, type: code }, state, success: false };
    }
  }
}
