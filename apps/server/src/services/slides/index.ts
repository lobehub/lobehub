import {
  buildBlankDeck,
  buildDeck,
  compileSlideEdits,
  describeDeck,
  resolveDeckTheme,
  type SlideEdit,
  SlideEditError,
  type SlideImageMap,
  withExpectations,
} from '@lobechat/builtin-tool-slides/deck';
import {
  type SlidesDeckReading,
  SlidesToolError,
  type SlidesToolService,
  type SlidesWriteOutcome,
} from '@lobechat/builtin-tool-slides/executionRuntime';
import type { SlidesProposal, SlidesProposalDecision } from '@lobechat/types';
import { FileSource } from '@lobechat/types';
import { nanoid } from '@lobechat/utils';

import { FileModel } from '@/database/models/file';
import { WorkModel } from '@/database/models/work';
import {
  type SaveSlidesFileParams,
  SLIDES_TOOL_IDENTIFIER,
  SlidesProposalLimitError,
  SlidesVersionConflictError,
  type SlidesWorkWithVersion,
} from '@/database/models/work/slides';
import type { LobeChatDatabase } from '@/database/type';

import { withDeck } from './engine';
import { createDeckFileStore, isPptx, MAX_DECK_BYTES, PPTX_MIME } from './files';

const HEX_COLOR = /^#[\da-f]{6}$/i;
const MAX_PROPOSAL_CHARS = 200_000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** The kernel refuses more in one change; stop reading before that. */
const MAX_IMAGES_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/gif', 'image/jpeg', 'image/png', 'image/webp']);

export interface SlidesRun {
  agentId?: string | null;
  messageId?: string | null;
  rootOperationId?: string;
  threadId?: string | null;
  toolCallId?: string | null;
  topicId?: string | null;
}

export interface SlidesScope {
  /**
   * A public agent answers where every member reads along, so it neither sees
   * nor uses what only the caller may see. Unset for the editor.
   */
  agentVisibility?: 'private' | 'public' | null;
  run?: SlidesRun;
  userId: string;
  workspaceId?: string;
}

export interface SlidesDeck {
  /** Whether the caller owns the deck; other members may only read it. */
  canEdit: boolean;
  fileId: string;
  name: string;
  proposals: SlidesProposal[];
  url: string;
  version: number;
  /** Null until the first edit of an uploaded file. */
  workId: string | null;
}

const safeFileName = (title: string) =>
  `${
    title
      .replaceAll(/[\\/:*?"<>|\n\r]+/g, ' ')
      .trim()
      .slice(0, 80) || 'Slides'
  }.pptx`;

/** What was changed and by which kind of kernel error, worded for the model. */
const describeEditError = (error: unknown): SlidesToolError | undefined => {
  if (error instanceof SlideEditError) {
    return new SlidesToolError(
      error.code === 'stale' ? 'stale' : 'invalid_input',
      `Edit ${error.index + 1}: ${error.message}${error.code === 'stale' ? ' Call readSlides and try again.' : ''}`,
    );
  }
};

/**
 * Decks for the agent's tools and the editor. A deck is addressed by any file
 * id it ever had; reads and writes always go to its latest version.
 */
export class SlidesService implements SlidesToolService {
  private readonly fileModel: FileModel;
  private readonly files;
  private readonly works: WorkModel;

  constructor(
    db: LobeChatDatabase,
    private readonly scope: SlidesScope,
  ) {
    const { userId, workspaceId } = scope;
    this.fileModel = new FileModel(db, userId, workspaceId);
    this.files = createDeckFileStore(db, userId, workspaceId);
    this.works = new WorkModel(db, userId, workspaceId);
  }

  private get publicOnly() {
    return !!this.scope.workspaceId && this.scope.agentVisibility === 'public';
  }

  private readable = async (fileId: string) => {
    const file = await this.fileModel.findById(fileId);
    return file && !(this.publicOnly && file.visibility !== 'public') ? file : undefined;
  };

  private findFile = async (fileId: string) => {
    const file = await this.readable(fileId);
    if (!file) throw new SlidesToolError('not_found', `Deck ${fileId} was not found.`);
    if (!isPptx(file)) {
      throw new SlidesToolError('invalid_input', `${file.name} is not a .pptx file.`);
    }
    if (file.size > MAX_DECK_BYTES) {
      throw new SlidesToolError('invalid_input', `${file.name} is too large to edit (over 50 MB).`);
    }
    return file;
  };

  /** The latest version of a deck, and its Work once it has one. */
  private resolve = async (fileId: string) => {
    const deck = await this.works.findSlidesByFileId(fileId);
    if (deck && this.publicOnly && deck.work.visibility !== 'public') {
      throw new SlidesToolError('not_found', `Deck ${fileId} was not found.`);
    }
    const file = await this.findFile(deck?.version.metadata?.fileId ?? fileId);
    return { deck, file };
  };

  private resolveOwned = async (fileId: string) => {
    const resolved = await this.resolve(fileId);
    const owner = resolved.deck?.work.userId ?? resolved.file.userId;
    if (owner !== this.scope.userId) {
      throw new SlidesToolError(
        'forbidden',
        'This deck belongs to another member; only its owner can change it.',
      );
    }
    return resolved;
  };

  private ensureWork = async ({
    deck,
    file,
  }: Awaited<ReturnType<SlidesService['resolve']>>): Promise<SlidesWorkWithVersion> =>
    deck ??
    (await this.works.ensureSlides({
      file: await this.files.describe(file),
      visibility: file.visibility ?? undefined,
    }));

  /**
   * Names one tool call for good. Providers reuse call ids (`call_0`) from step
   * to step, so the id alone would mistake a new edit for a repeated one.
   */
  private get callKey() {
    const { messageId, rootOperationId, toolCallId } = this.scope.run ?? {};
    if (!toolCallId) return undefined;
    return [messageId ?? rootOperationId, toolCallId].filter(Boolean).join(':');
  }

  private provenance = () => {
    const run = this.scope.run;
    return {
      agentId: run?.agentId,
      messageId: run?.messageId ?? undefined,
      rootOperationId: run?.rootOperationId,
      threadId: run?.threadId,
      toolCallId: this.callKey,
      topicId: run?.topicId ?? undefined,
    };
  };

  private save = async (params: Omit<SaveSlidesFileParams, 'provenance'>) => {
    try {
      const saved = await this.works.saveSlidesFile({ ...params, provenance: this.provenance() });
      if (saved.replacedFileId) await this.discard(saved.replacedFileId);
      // The same tool call was already saved; its first file stays.
      if (saved.version.metadata?.fileId !== params.file.fileId) {
        await this.discard(params.file.fileId);
      }
      return saved;
    } catch (error) {
      if (error instanceof SlidesVersionConflictError) {
        await this.discard(params.file.fileId);
        throw new SlidesToolError(
          'conflict',
          'The deck was changed while you were editing. Read it again and redo the change.',
        );
      }
      throw error;
    }
  };

  /** Remove a file this service wrote, unless the deck's history still names it. */
  private discard = async (fileId: string) => {
    if (await this.works.isWorkVersionFile(fileId)) return;
    await this.files.discard(fileId);
  };

  private loadImages = async (edits: SlideEdit[]): Promise<SlideImageMap> => {
    const ids = [
      ...new Set(edits.flatMap((edit) => (edit.op === 'addImage' && edit.fileId) || [])),
    ];
    const images: SlideImageMap = {};
    let total = 0;
    // One at a time: the model decides how many there are.
    for (const id of ids) {
      const file = await this.readable(id);
      if (!file || !IMAGE_TYPES.has(file.fileType) || file.size > MAX_IMAGE_BYTES) continue;
      total += file.size;
      if (total > MAX_IMAGES_BYTES) {
        throw new SlidesToolError(
          'invalid_input',
          'The images of these edits are over 8 MB together. Add them in several calls.',
        );
      }
      const bytes = await this.files.read(file);
      images[id] = { base64: Buffer.from(bytes).toString('base64'), contentType: file.fileType };
    }
    return images;
  };

  create: SlidesToolService['create'] = async (params) => {
    if (params.accentColor && !HEX_COLOR.test(params.accentColor)) {
      throw new SlidesToolError('invalid_input', '`accentColor` must be a #rrggbb color.');
    }
    const { topicId } = this.scope.run ?? {};
    if (!topicId) {
      throw new SlidesToolError('unavailable', 'Decks can be created only inside a conversation.');
    }
    const theme = resolveDeckTheme(params);
    const bytes = await withDeck(buildBlankDeck(theme, params.title), (handle) => {
      buildDeck(handle, params.slides, theme);
      return handle.save();
    });

    const name = safeFileName(params.title);
    const visibility = this.publicOnly ? 'public' : 'private';
    const file = await this.files.write(bytes, name, visibility);
    await this.works.registerFile({
      ...this.provenance(),
      description: 'PowerPoint',
      // A path of its own: two decks with one title are two Works.
      filePath: `slides/${file.fileId}/${name}`,
      metadata: {
        fileId: file.fileId,
        filePath: name,
        fileSize: file.size,
        fileUrl: file.url,
        mimeType: PPTX_MIME,
      },
      title: name,
      toolIdentifier: SLIDES_TOOL_IDENTIFIER,
      toolName: 'createSlides',
      topicId,
      userId: this.scope.userId,
      visibility,
    });

    return {
      changes: [],
      fileId: file.fileId,
      slideCount: params.slides.length,
      title: name,
      version: 1,
    };
  };

  read: SlidesToolService['read'] = async ({ fileId, slides }): Promise<SlidesDeckReading> => {
    const { deck, file } = await this.resolve(fileId);
    const outline = await withDeck(await this.files.read(file), (handle) =>
      describeDeck(handle.snapshot(), { layouts: handle.layouts(), slides }),
    );
    return {
      fileId: deck?.originFileId ?? file.id,
      outline,
      proposals: deck?.work.metadata?.slides?.proposals ?? [],
      title: deck?.work.title ?? file.name,
      version: deck?.version.version ?? 1,
    };
  };

  /**
   * The agent may keep working on a deck it made in this very run. Once the
   * run is over the deck is the user's, and changes wait for their review.
   */
  private isOwnDraft = (deck: SlidesWorkWithVersion | null) => {
    const operation = this.scope.run?.rootOperationId;
    return (
      !!operation &&
      deck?.version.rootOperationId === operation &&
      deck.version.toolIdentifier === SLIDES_TOOL_IDENTIFIER &&
      !deck.version.toolCallId?.startsWith('slides-session:')
    );
  };

  edit: SlidesToolService['edit'] = async (params): Promise<SlidesWriteOutcome> => {
    const resolved = await this.resolveOwned(params.fileId);
    const { deck, file } = resolved;
    const images = await this.loadImages(params.edits);
    const draft = this.isOwnDraft(deck);

    // Applying the edits proves they work before the user is asked about them.
    const result = await withDeck(await this.files.read(file), (handle) => {
      try {
        const snapshot = handle.snapshot();
        const edits = withExpectations(snapshot, params.edits);
        const { changes, edits: compiled } = compileSlideEdits(snapshot, edits, images);
        const proposal = handle.propose(SLIDES_TOOL_IDENTIFIER, params.summary, compiled);
        handle.acceptProposal(proposal.id);
        return {
          bytes: draft ? handle.save() : undefined,
          changes,
          edits,
          slideCount: handle.snapshot().slides.length,
        };
      } catch (error) {
        const known = describeEditError(error);
        if (known) throw known;
        // The kernel's own refusals name the edit and the reason.
        throw new SlidesToolError(
          'invalid_input',
          `The edits could not be applied: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    });

    const work = await this.ensureWork(resolved);
    const title = work.work.title ?? file.name;

    if (result.bytes) {
      const next = await this.files.write(result.bytes, file.name, file.visibility ?? undefined);
      const saved = await this.save({
        expectedFileId: file.id,
        file: next,
        toolName: 'editSlides',
        workId: work.work.id,
      });
      return {
        changes: result.changes,
        fileId: work.originFileId,
        slideCount: result.slideCount,
        title,
        version: saved.version.version,
      };
    }

    const proposal: SlidesProposal = {
      agentId: this.scope.run?.agentId,
      changes: result.changes,
      createdAt: new Date().toISOString(),
      edits: result.edits,
      // One tool call makes one proposal, also when the call is retried.
      id: this.callKey ?? nanoid(),
      status: 'pending',
      summary: params.summary.trim().slice(0, 300),
    };
    if (JSON.stringify(proposal).length > MAX_PROPOSAL_CHARS) {
      throw new SlidesToolError(
        'invalid_input',
        'These edits are too large to review at once. Split them into several editSlides calls.',
      );
    }
    try {
      await this.works.putSlidesProposal(work.work.id, proposal);
    } catch (error) {
      if (error instanceof SlidesProposalLimitError) {
        throw new SlidesToolError(
          'conflict',
          'Too many changes are already waiting for the user. Ask them to review those first.',
        );
      }
      throw error;
    }
    return {
      changes: result.changes,
      fileId: work.originFileId,
      proposalId: proposal.id,
      slideCount: result.slideCount,
      title,
      version: work.version.version,
    };
  };

  list: SlidesToolService['list'] = async () => {
    const decks = await this.works.listSlides({
      publicOnly: this.publicOnly,
      topicId: this.scope.run?.topicId,
    });
    return decks.map(({ originFileId, version, work }) => ({
      fileId: originFileId,
      title: work.title ?? 'Slides',
      updatedAt: new Date(work.updatedAt).toISOString(),
      version: version.version,
    }));
  };

  // --- Editor ---

  getDeck = async (fileId: string): Promise<SlidesDeck> => {
    const { deck, file } = await this.resolve(fileId);
    const { url } = await this.files.describe(file);
    return {
      canEdit: (deck?.work.userId ?? file.userId) === this.scope.userId,
      fileId: file.id,
      name: deck?.work.title ?? file.name,
      proposals: (deck?.work.metadata?.slides?.proposals ?? []).filter(
        ({ status }) => status === 'pending',
      ),
      url: url!,
      version: deck?.version.version ?? 1,
      workId: deck?.work.id ?? null,
    };
  };

  /**
   * Images one pending suggestion adds, for the editor to show and accept it.
   * One at a time: the size limit holds per suggestion, not for all of them.
   */
  getProposalImages = async (fileId: string, proposalId: string): Promise<SlideImageMap> => {
    const { deck } = await this.resolve(fileId);
    const proposal = deck?.work.metadata?.slides?.proposals?.find(
      ({ id, status }) => id === proposalId && status === 'pending',
    );
    return this.loadImages(proposal?.edits ?? []);
  };

  /** Make a file the editor uploaded the deck's current version. */
  saveUpload = async (params: {
    decision?: SlidesProposalDecision;
    expectedFileId: string;
    fileId: string;
    sessionId?: string;
  }): Promise<SlidesDeck> => {
    const resolved = await this.resolveOwned(params.expectedFileId);
    // The same save again: its first answer got lost on the way.
    if (resolved.file.id === params.fileId) return this.getDeck(params.fileId);
    const upload = await this.fileModel.findById(params.fileId);
    if (
      !upload ||
      upload.userId !== this.scope.userId ||
      upload.source !== FileSource.Slides ||
      !isPptx(upload)
    ) {
      throw new SlidesToolError('not_found', 'The saved file was not found.');
    }
    if (upload.size > MAX_DECK_BYTES) {
      await this.discard(upload.id);
      throw new SlidesToolError('invalid_input', 'The deck is over 50 MB.');
    }
    // Everyone who could read the deck can read its next version.
    const { visibility } = resolved.file;
    if (visibility && visibility !== upload.visibility) {
      await this.fileModel.setVisibility(upload.id, visibility);
    }
    const work = await this.ensureWork(resolved);
    await this.save({
      decision: params.decision,
      expectedFileId: params.expectedFileId,
      file: await this.files.describe(upload),
      sessionId: params.sessionId,
      toolName: 'saveSlides',
      workId: work.work.id,
    });
    return this.getDeck(params.fileId);
  };

  rejectProposals = async (fileId: string, ids: string[]): Promise<SlidesDeck> => {
    const { deck } = await this.resolveOwned(fileId);
    if (deck) await this.works.decideSlidesProposals(deck.work.id, { rejected: ids });
    return this.getDeck(fileId);
  };

  listVersions = async (fileId: string) => {
    const { deck, file } = await this.resolve(fileId);
    if (!deck) {
      return [
        { byAgent: false, createdAt: file.createdAt, current: true, fileId: file.id, version: 1 },
      ];
    }
    const versions = await this.works.listVersions(deck.work.id);
    return versions.flatMap((item) =>
      item.metadata?.fileId
        ? [
            {
              byAgent: !!item.rootOperationId,
              createdAt: item.createdAt,
              current: item.id === deck.version.id,
              fileId: item.metadata.fileId,
              version: item.version,
            },
          ]
        : [],
    );
  };

  /** Bring an old version back as a new one; nothing in the history is lost. */
  restoreVersion = async (params: { expectedFileId: string; version: number }) => {
    const { deck } = await this.resolveOwned(params.expectedFileId);
    if (!deck) throw new SlidesToolError('not_found', 'This deck has no earlier version.');
    const versions = await this.works.listVersions(deck.work.id);
    const source = versions.find((item) => item.version === params.version)?.metadata?.fileId;
    if (!source) throw new SlidesToolError('not_found', 'That version was not found.');
    const file = await this.findFile(source);
    // A copy: one file id must keep naming one place in the history.
    const copy = await this.files.write(
      await this.files.read(file),
      file.name,
      file.visibility ?? undefined,
    );
    await this.save({
      expectedFileId: params.expectedFileId,
      file: copy,
      toolName: 'restoreSlides',
      workId: deck.work.id,
    });
    return this.getDeck(copy.fileId);
  };

  /**
   * Remove the files behind a deleted deck. They are not in the library, so
   * nobody could free them later; the user's own upload stays there.
   */
  deleteFiles = async (fileIds: string[]) => {
    for (const fileId of fileIds) await this.discard(fileId);
  };
}
