'use client';

import type { AgentSpeakingLinesResult } from '@lobechat/prompts';
import { Button, ChipSelect, Flexbox, Text } from '@lobehub/ui';
import { RefreshCw, Undo2, WandSparkles } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';
import { globalHelpers } from '@/store/global/helpers';

import {
  canPickLine,
  composeSpeakingStyle,
  SPEAKING_LINES_MAX_PICKED,
  writeSpeakingLines,
} from './composeStyle';

interface SpeakingLinesProps {
  agentId: string;
  onApply: (style: string) => void;
  /** What the field holds now, saved or not. */
  style: string;
}

/**
 * Lines a new agent could say often, for the user to pick the ones that sound right. There is no
 * history to learn a voice from yet, so the voice starts from the lines.
 */
const SpeakingLines = memo<SpeakingLinesProps>(({ agentId, onApply, style }) => {
  const { t } = useTranslation('setting');
  const meta = useAgentStore(agentSelectors.getAgentMetaById(agentId));
  const systemRole = useAgentStore(agentByIdSelectors.getAgentSystemRoleById(agentId));

  const [candidates, setCandidates] = useState<AgentSpeakingLinesResult>();
  const [picked, setPicked] = useState<string[]>([]);
  const [status, setStatus] = useState<'failed' | 'idle' | 'loading'>('idle');
  const [previousStyle, setPreviousStyle] = useState<string>();
  const seen = useRef<string[]>([]);
  const request = useRef<AbortController>(undefined);

  useEffect(() => () => request.current?.abort(), []);

  const heading = t('settingAgent.speakingStyle.lines.styleHeading');

  const generate = async () => {
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setStatus('loading');
    try {
      const result = await writeSpeakingLines(
        {
          agentId,
          currentStyle: style,
          description: meta.description,
          locale: globalHelpers.getCurrentLanguage(),
          name: meta.name,
          seen: seen.current,
          systemRole,
          title: meta.title,
        },
        controller,
      );
      if (controller.signal.aborted) return;
      seen.current = [...seen.current, ...result.lines];
      setCandidates(result);
      setPicked([]);
      setPreviousStyle(undefined);
      setStatus('idle');
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error('Failed to suggest speaking lines:', error);
      setStatus('failed');
    }
  };

  const apply = () => {
    if (!candidates) return;
    setPreviousStyle(style);
    onApply(composeSpeakingStyle({ heading, lines: picked, typing: candidates.typing }));
    setCandidates(undefined);
  };

  const undo = () => {
    onApply(previousStyle ?? '');
    setPreviousStyle(undefined);
  };

  const loading = status === 'loading';
  const failed = status === 'failed' && (
    <Text role={'alert'} type={'danger'}>
      {t('settingAgent.speakingStyle.lines.failed')}
    </Text>
  );

  if (!candidates)
    return (
      <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
        <Button
          icon={WandSparkles}
          loading={loading}
          size={'small'}
          variant={'secondary'}
          onClick={() => void generate()}
        >
          {t('settingAgent.speakingStyle.lines.generate')}
        </Button>
        {previousStyle !== undefined && (
          <Button icon={Undo2} size={'small'} type={'text'} onClick={undo}>
            {t('settingAgent.speakingStyle.lines.undo')}
          </Button>
        )}
        {failed}
      </Flexbox>
    );

  const draft = { heading, lines: picked, typing: candidates.typing };

  return (
    <Flexbox gap={12}>
      <ChipSelect
        disabled={loading}
        label={t('settingAgent.speakingStyle.lines.pick', { count: SPEAKING_LINES_MAX_PICKED })}
        showCount={false}
        value={picked}
        options={candidates.lines.map((line) => ({
          disabled: !picked.includes(line) && !canPickLine(line, draft),
          value: line,
        }))}
        onChange={setPicked}
      />
      <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
        <Button
          disabled={loading || picked.length === 0}
          size={'small'}
          type={'primary'}
          onClick={apply}
        >
          {t('settingAgent.speakingStyle.lines.apply')}
        </Button>
        <Button
          icon={RefreshCw}
          loading={loading}
          size={'small'}
          variant={'secondary'}
          onClick={() => void generate()}
        >
          {t('settingAgent.speakingStyle.lines.refresh')}
        </Button>
        <Button
          size={'small'}
          type={'text'}
          onClick={() => {
            request.current?.abort();
            setStatus('idle');
            setCandidates(undefined);
          }}
        >
          {t('settingAgent.speakingStyle.lines.close')}
        </Button>
        {failed}
      </Flexbox>
    </Flexbox>
  );
});

SpeakingLines.displayName = 'SpeakingLines';

export default SpeakingLines;
