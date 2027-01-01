'use client';

import { Button, ChipSelect, Flexbox, Text } from '@lobehub/ui';
import { RefreshCw, Undo2, WandSparkles } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { canPickLine, SPEAKING_LINES_MAX_PICKED } from '@/services/agentVoice/speakingLines';

import { type SpeakingLinesParams, useSpeakingLines } from './useSpeakingLines';

/** Offers lines the agent could say, and sets up its whole voice from the ones the user picks. */
const SpeakingLines = memo<Omit<SpeakingLinesParams, 'heading'>>((props) => {
  const { t } = useTranslation('setting');
  const heading = t('settingAgent.speakingStyle.lines.styleHeading');
  const {
    apply,
    candidates,
    canUndo,
    close,
    generate,
    picked,
    retrySetUp,
    setPicked,
    status,
    undo,
  } = useSpeakingLines({ ...props, heading });

  const loading = status === 'loading';
  const settingUp = status === 'settingUp';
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
          loading={loading || settingUp}
          size={'small'}
          variant={'secondary'}
          onClick={() => void generate()}
        >
          {t('settingAgent.speakingStyle.lines.generate')}
        </Button>
        {settingUp && (
          <Text role={'status'} type={'secondary'}>
            {t('settingAgent.speakingStyle.lines.settingUp')}
          </Text>
        )}
        {status === 'setupFailed' && (
          <>
            <Text role={'alert'} type={'danger'}>
              {t('settingAgent.speakingStyle.lines.setupFailed')}
            </Text>
            <Button size={'small'} variant={'secondary'} onClick={() => void retrySetUp()}>
              {t('settingAgent.speakingStyle.lines.retry')}
            </Button>
          </>
        )}
        {canUndo && (
          <Button icon={Undo2} size={'small'} type={'text'} onClick={() => void undo()}>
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
        <Button size={'small'} type={'text'} onClick={close}>
          {t('settingAgent.speakingStyle.lines.close')}
        </Button>
        {failed}
      </Flexbox>
    </Flexbox>
  );
});

SpeakingLines.displayName = 'SpeakingLines';

export default SpeakingLines;
