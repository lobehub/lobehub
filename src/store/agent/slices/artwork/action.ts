import type { AgentArtworkPromptInput, AgentArtworkStyle } from '@lobechat/prompts';
import {
  buildAgentArtworkPrompt,
  buildCharacterSheetPrompt,
  characterStyleDirectionOf,
} from '@lobechat/prompts';
import type { AgentProfile } from '@lobechat/types';
import { omitBy } from 'es-toolkit/compat';

import {
  autoPickLines,
  composeSpeakingStyle,
  writeSpeakingLines,
} from '@/services/agentVoice/speakingLines';
import {
  composeMissingVoice,
  lacksVoiceSetup,
  type VoiceFields,
  writeVoiceSetup,
} from '@/services/agentVoice/voiceSetup';
import { generateArtworkImage } from '@/services/artworkGeneration';
import {
  isCharacterTextIncomplete,
  writeCharacterCardText,
} from '@/services/artworkGeneration/characterCardText';
import { writeCoverPlace } from '@/services/artworkGeneration/coverPlace';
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
  /** Told when the voice could not be written; the card goes on without it. */
  onVoiceFailed?: () => void;
  /** The agent's own artwork. Without one a new character is designed in `style`. */
  referenceImageUrl?: string;
  style: AgentArtworkStyle;
  styleReferenceImageUrls?: string[];
  /** How the agent talks is written too, where that is still empty. */
  voice: {
    /** Stands above the sample lines in the speaking style. */
    heading: string;
    /** Off for the agent that opens no conversation of its own. */
    withOpening: boolean;
    /** Off for the agent that never reads a speaking style. */
    withStyle: boolean;
  };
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
      // The user's own words say what to paint; otherwise the character card does.
      const coverPlace =
        input.kind === 'background' && !input.direction?.trim()
          ? await writeCoverPlace(
              {
                agentId: input.id,
                description: input.description,
                name: input.name,
                profile: this.#get().agentMap[input.id]?.profile ?? undefined,
                systemRole: input.systemRole,
                title: input.title,
              },
              job.controller,
            )
          : undefined;
      job.controller.signal.throwIfAborted();

      const url = await generateArtworkImage({
        buildPrompt: (references) =>
          buildAgentArtworkPrompt({ coverPlace, ...input, ...references }),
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
   * Fills the empty voice fields: the speaking style from lines written for the agent, then what it
   * shows while it works and how it opens a conversation. Anything already there is kept.
   */
  #writeMissingVoice = async (
    id: string,
    locale: string,
    { heading, withOpening, withStyle }: GenerateAgentCharacterCardInput['voice'],
    controller: AbortController,
  ): Promise<void> => {
    const readAgent = () => this.#get().agentMap[id] ?? {};
    const readFields = (): VoiceFields => {
      const { chatConfig, openingMessage, openingQuestions } = readAgent();
      return {
        openingMessage: openingMessage?.trim() ?? '',
        openingQuestions: (openingQuestions ?? []).filter((item) => item !== undefined),
        speakingStyle: chatConfig?.speakingStyle?.trim() ?? '',
        workingStatusText: chatConfig?.workingStatusText?.trim() ?? '',
      };
    };
    const { description, name, systemRole, title } = readAgent();
    const about = { agentId: id, description, locale, name, systemRole, title };
    const save = (config: Parameters<AgentStore['updateAgentConfigById']>[1]) =>
      this.#get().updateAgentConfigById(id, config, { rethrow: true, showErrorMessage: false });

    const lacksStyle = () => withStyle && !readFields().speakingStyle;
    if (!lacksStyle() && !lacksVoiceSetup(readFields(), withOpening)) return;
    this.#setGenerationState(id, { kind: 'sheet', status: 'generating', writing: true });

    // A style of the user's own holds both how it types and its lines.
    let voice = { lines: [] as string[], typing: readFields().speakingStyle };
    if (!voice.typing) {
      const written = await writeSpeakingLines(about, controller);
      controller.signal.throwIfAborted();
      voice = { lines: autoPickLines(written, heading), typing: written.typing };
      if (lacksStyle())
        await save({ chatConfig: { speakingStyle: composeSpeakingStyle({ heading, ...voice }) } });
      controller.signal.throwIfAborted();
    }

    if (!lacksVoiceSetup(readFields(), withOpening)) return;
    const setup = await writeVoiceSetup(
      { ...about, ...voice, openingMessage: readFields().openingMessage },
      controller,
    );
    controller.signal.throwIfAborted();
    await save(composeMissingVoice({ now: readFields(), setup, withOpening }));
  };

  /**
   * Writes the voice the agent still lacks, then whatever text the character card lacks, then draws
   * its sheet from that text, so the habits and objects in the notes are the ones in the picture.
   * Text already there is kept.
   */
  generateAgentCharacterCard = ({
    id,
    locale,
    onVoiceFailed,
    referenceImageUrl,
    style,
    styleReferenceImageUrls,
    voice,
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

      // The voice comes first: the card explains who talks like that. The two are not saved at the
      // same time, because each save brings back the whole agent.
      try {
        await this.#writeMissingVoice(id, locale, voice, job.controller);
      } catch (error) {
        signal.throwIfAborted();
        console.error('Failed to write the voice of the agent:', error);
        onVoiceFailed?.();
      }
      signal.throwIfAborted();

      if (isCharacterTextIncomplete(readAgent().profile)) {
        this.#setGenerationState(id, { kind: 'sheet', status: 'generating', writing: true });
        const written = await writeCharacterCardText(
          { ...readAgent(), agentId: id, locale },
          job.controller,
        );
        signal.throwIfAborted();
        await this.updateAgentProfileById(id, { ...written, ...readAgent().profile });
        // Saving is not tied to this job: stop here when it was cancelled meanwhile.
        signal.throwIfAborted();
      }

      this.#setGenerationState(id, { kind: 'sheet', status: 'generating' });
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
