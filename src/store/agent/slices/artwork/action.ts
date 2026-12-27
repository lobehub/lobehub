import type { AgentArtworkPromptInput, AgentArtworkStyle } from '@lobechat/prompts';
import {
  buildAgentArtworkPrompt,
  buildCharacterSheetPrompt,
  characterStyleDirectionOf,
} from '@lobechat/prompts';
import type { AgentProfile } from '@lobechat/types';
import { omitBy } from 'es-toolkit/compat';

import { generateArtworkImage } from '@/services/artworkGeneration';
import {
  isCharacterTextIncomplete,
  writeCharacterCardText,
} from '@/services/artworkGeneration/characterCardText';
import { generationService } from '@/services/generation';
import type { StoreSetter } from '@/store/types';

import type { AgentStore } from '../../store';
import type { AgentArtworkGenerationState } from './initialState';

interface AgentArtworkGenerationJob {
  controller: AbortController;
  generationId?: string;
}

interface GenerateAgentArtworkInput extends AgentArtworkPromptInput {
  /**
   * Post-processes the generated image before it is saved — the transparent
   * cut-out for avatars. Lives with the caller because it needs the file store,
   * which already depends on this store.
   */
  finalize?: (url: string) => Promise<string>;
  /** False for companion artwork that is previewed without replacing the avatar or cover. */
  persist?: boolean;
}

interface GenerateAgentCharacterCardInput {
  id: string;
  /** Language the card is written in. */
  locale: string;
  /** The agent's own artwork. Without one a new character is designed in `style`. */
  referenceImageUrl?: string;
  style: AgentArtworkStyle;
  styleReferenceImageUrls?: string[];
}

type Setter = StoreSetter<AgentStore>;

export const createAgentArtworkSlice = (set: Setter, get: () => AgentStore, _api?: unknown) =>
  new AgentArtworkActionImpl(set, get, _api);

export class AgentArtworkActionImpl {
  readonly #generationJobs = new Map<string, AgentArtworkGenerationJob>();
  readonly #get: () => AgentStore;
  readonly #set: Setter;

  constructor(set: Setter, get: () => AgentStore, _api?: unknown) {
    void _api;
    this.#set = set;
    this.#get = get;
  }

  cancelAgentArtworkGeneration = async (agentId: string): Promise<void> => {
    const job = this.#generationJobs.get(agentId);
    if (!job) {
      this.#setGenerationState(agentId, undefined);
      return;
    }

    job.controller.abort(new DOMException('Agent artwork generation cancelled', 'AbortError'));
    this.#setGenerationState(agentId, undefined);

    if (job.generationId) await generationService.deleteGeneration(job.generationId);
  };

  #setGenerationState = (agentId: string, value: AgentArtworkGenerationState | undefined) => {
    this.#set(
      (state) => {
        const agentArtworkGenerationMap = { ...state.agentArtworkGenerationMap };
        if (value) agentArtworkGenerationMap[agentId] = value;
        else delete agentArtworkGenerationMap[agentId];

        return { agentArtworkGenerationMap };
      },
      false,
      'setAgentArtworkGenerationState',
    );
  };

  /**
   * Runs one generation per agent at a time and owns its state on every surface: resolves with
   * `undefined` when another one is running or this one was cancelled, and throws on failure.
   */
  #runGeneration = async <T>(
    agentId: string,
    kind: AgentArtworkGenerationState['kind'],
    run: (job: AgentArtworkGenerationJob) => Promise<T>,
  ): Promise<T | undefined> => {
    if (this.#get().agentArtworkGenerationMap[agentId]?.status === 'generating') return;

    const job: AgentArtworkGenerationJob = { controller: new AbortController() };
    this.#generationJobs.set(agentId, job);
    this.#setGenerationState(agentId, { kind, status: 'generating' });

    try {
      const result = await run(job);
      this.#setGenerationState(agentId, undefined);
      return result;
    } catch (error) {
      if (job.controller.signal.aborted) return;

      console.error('Failed to generate agent artwork:', error);
      this.#setGenerationState(agentId, {
        error: error instanceof Error ? error.message : 'Image generation failed',
        kind,
        status: 'error',
      });
      throw error;
    } finally {
      if (this.#generationJobs.get(agentId) === job) this.#generationJobs.delete(agentId);
    }
  };

  generateAgentArtwork = (input: GenerateAgentArtworkInput): Promise<string | undefined> =>
    this.#runGeneration(input.id, input.kind, async (job) => {
      const url = await generateArtworkImage({
        buildPrompt: (references) => buildAgentArtworkPrompt({ ...input, ...references }),
        composition: input.composition,
        kind: input.kind,
        onGenerationCreated: (generationId) => {
          job.generationId = generationId;
        },
        referenceImageUrl: input.referenceImageUrl,
        signal: job.controller.signal,
        styleReferenceImageUrls: input.styleReferenceImageUrls,
        topicTitle: input.kind === 'avatar' ? 'Agent avatar' : 'Agent background',
      });

      if (input.persist !== false) {
        const savedUrl = input.finalize ? await input.finalize(url) : url;
        job.controller.signal.throwIfAborted();

        await this.#get().updateAgentMetaById(
          input.id,
          input.kind === 'avatar' ? { avatar: savedUrl } : { backgroundColor: savedUrl },
        );
      }
      // Resolves with the generated original even when a finalized copy was
      // saved: callers chain it into the next generation as a reference, where
      // the opaque source reads better than a cut-out with no backdrop.
      return url;
    });

  /**
   * Merges into the saved character sheet, which the server replaces as a whole. Reads the current
   * one at the moment of saving, so a slow generation never writes back text edited meanwhile; an
   * empty value removes its field.
   */
  updateAgentProfileById = async (agentId: string, patch: Partial<AgentProfile>): Promise<void> => {
    const profile = { ...this.#get().agentMap[agentId]?.profile, ...patch } as AgentProfile;

    await this.#get().updateAgentMetaById(
      agentId,
      { profile: omitBy(profile, (value) => value === undefined || value === '') },
      { rethrow: true },
    );
  };

  /**
   * Writes whatever text the character card still lacks, then draws its sheet from that text, so
   * the habits and objects in the notes are the ones in the picture. Text already there is kept.
   */
  generateAgentCharacterCard = ({
    id,
    locale,
    referenceImageUrl,
    style,
    styleReferenceImageUrls,
  }: GenerateAgentCharacterCardInput): Promise<string | undefined> =>
    this.#runGeneration(id, 'sheet', async (job) => {
      const { signal } = job.controller;
      const readAgent = () => {
        const { chatConfig, description, name, profile, systemRole, title } =
          this.#get().agentMap[id] ?? {};
        return {
          description,
          name,
          profile: (profile ?? undefined) as AgentProfile | undefined,
          speakingStyle: chatConfig?.speakingStyle,
          systemRole,
          title,
        };
      };

      if (isCharacterTextIncomplete(readAgent().profile)) {
        const written = await writeCharacterCardText(
          { ...readAgent(), agentId: id, locale },
          job.controller,
        );
        signal.throwIfAborted();
        await this.updateAgentProfileById(id, { ...written, ...readAgent().profile });
        // Saving is not tied to this job: stop here when it was cancelled meanwhile.
        signal.throwIfAborted();
      }

      const url = await generateArtworkImage({
        buildPrompt: (references) =>
          buildCharacterSheetPrompt({
            ...readAgent(),
            ...references,
            styleDirection: characterStyleDirectionOf(style),
          }),
        composition: 'sheet',
        kind: 'avatar',
        onGenerationCreated: (generationId) => {
          job.generationId = generationId;
        },
        referenceImageUrl,
        signal,
        // References to a look and to the character itself contradict each other.
        styleReferenceImageUrls: referenceImageUrl ? undefined : styleReferenceImageUrls,
        topicTitle: 'Agent character sheet',
      });
      signal.throwIfAborted();
      await this.updateAgentProfileById(id, { characterSheet: url });

      return url;
    });
}

export type AgentArtworkSliceAction = Pick<AgentArtworkActionImpl, keyof AgentArtworkActionImpl>;
