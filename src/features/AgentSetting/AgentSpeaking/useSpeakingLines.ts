import type { AgentSpeakingLinesResult, AgentVoiceSetupResult } from '@lobechat/prompts';
import { useEffect, useRef, useState } from 'react';

import { composeSpeakingStyle, writeSpeakingLines } from '@/services/agentVoice/speakingLines';
import {
  composeVoicePatch,
  composeVoiceRestore,
  type VoiceFields,
  writeVoiceSetup,
} from '@/services/agentVoice/voiceSetup';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors, builtinAgentSelectors } from '@/store/agent/selectors';
import { globalHelpers } from '@/store/global/helpers';

import { useStoreApi } from '../store';
import { selectors } from '../store/selectors';

export interface SpeakingLinesParams {
  agentId: string;
  /** Stands above the picked lines in the style. */
  heading: string;
  onApply: (style: string) => Promise<void>;
  /** What the field holds now, saved or not. */
  style: string;
}

/**
 * Lines a new agent could say often, for the user to pick the ones that sound right. There is no
 * history to learn a voice from yet, so the voice starts from the lines, and the rest of the setup
 * (what it shows while it works, how it opens a conversation) is written to match them.
 */
export const useSpeakingLines = ({ agentId, heading, onApply, style }: SpeakingLinesParams) => {
  const meta = useAgentStore(agentSelectors.getAgentMetaById(agentId));
  const systemRole = useAgentStore(agentByIdSelectors.getAgentSystemRoleById(agentId));
  // The inbox agent has no opening of its own to set.
  const withOpening = !useAgentStore(builtinAgentSelectors.isInboxAgent);
  const updateConfig = useAgentStore((s) => s.updateAgentConfigById);
  const settings = useStoreApi();

  const [candidates, setCandidates] = useState<AgentSpeakingLinesResult>();
  const [picked, setPicked] = useState<string[]>([]);
  const [status, setStatus] = useState<'failed' | 'idle' | 'loading' | 'setupFailed' | 'settingUp'>(
    'idle',
  );
  // What was picked last, and the fields as they were before it.
  const [applied, setApplied] = useState<{
    before: VoiceFields;
    lines: string[];
    typing: string;
  }>();
  const seen = useRef<string[]>([]);
  const request = useRef<AbortController>(undefined);
  // Written but not saved: another try saves it instead of writing a new one.
  const unsaved = useRef<{ before: VoiceFields; setup: AgentVoiceSetupResult }>(undefined);

  useEffect(() => () => request.current?.abort(), []);

  const about = () => ({
    agentId,
    description: meta.description,
    locale: globalHelpers.getCurrentLanguage(),
    name: meta.name,
    systemRole,
    title: meta.title,
  });

  const readFields = (): VoiceFields => {
    const state = settings.getState();
    return {
      openingMessage: selectors.openingMessage(state) ?? '',
      openingQuestions: selectors.openingQuestions(state),
      speakingStyle: style,
      workingStatusText: selectors.chatConfig(state).workingStatusText ?? '',
    };
  };

  const startRequest = () => {
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    return controller;
  };

  const generate = async () => {
    const controller = startRequest();
    setStatus('loading');
    try {
      const result = await writeSpeakingLines(
        { ...about(), currentStyle: style, seen: seen.current },
        controller,
      );
      if (controller.signal.aborted) return;
      seen.current = [...seen.current, ...result.lines];
      setCandidates(result);
      setPicked([]);
      setApplied(undefined);
      setStatus('idle');
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('Failed to suggest speaking lines:', error);
      setStatus('failed');
    }
  };

  const setUp = async (voice: { lines: string[]; typing: string }, saved?: Promise<void>) => {
    const controller = startRequest();
    setStatus('settingUp');
    try {
      if (!unsaved.current) {
        const before = readFields();
        const setup = await writeVoiceSetup(
          { ...about(), ...voice, openingMessage: withOpening ? before.openingMessage : undefined },
          controller,
        );
        if (controller.signal.aborted) return;
        unsaved.current = { before, setup };
      }
      // A second save would cancel the first one while it is still on its way.
      await saved;
      if (controller.signal.aborted) return;
      await updateConfig(
        agentId,
        composeVoicePatch({ ...unsaved.current, now: readFields(), withOpening }),
        { rethrow: true },
      );
      unsaved.current = undefined;
      if (!controller.signal.aborted) setStatus('idle');
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('Failed to set up the voice:', error);
      setStatus('setupFailed');
    }
  };

  const apply = () => {
    if (!candidates) return;
    const voice = { lines: picked, typing: candidates.typing };
    unsaved.current = undefined;
    setApplied({ before: readFields(), ...voice });
    setCandidates(undefined);
    void setUp(voice, onApply(composeSpeakingStyle({ heading, ...voice })));
  };

  const undo = async () => {
    if (!applied) return;
    unsaved.current = undefined;
    setApplied(undefined);
    setStatus('idle');
    try {
      await updateConfig(agentId, composeVoiceRestore(applied.before, withOpening), {
        rethrow: true,
      });
    } catch {
      // Already reported by the store; the way back stays for another try.
      setApplied(applied);
    }
  };

  const close = () => {
    request.current?.abort();
    setStatus('idle');
    setCandidates(undefined);
  };

  return {
    apply,
    candidates,
    canUndo: !!applied && status !== 'settingUp',
    close,
    generate,
    picked,
    retrySetUp: () => (applied ? setUp(applied) : undefined),
    setPicked,
    status,
    undo,
  };
};
