'use client';

import { memo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { setBootDraft, useBootDraft } from './bootDraft';
import InputFallback from './InputArea/InputFallback';
import { loadHomeEditorInput } from './InputArea/useProgressiveEditor';

// Typing starts while the workspace context resolves. Nothing here reads
// account or workspace data, and sending stays disabled until Home mounts.
const HomeBootComposer = memo(() => {
  const { t } = useTranslation('home');
  const value = useBootDraft();

  // Start the editor chunk now, so Home swaps in the rich editor sooner.
  useEffect(() => {
    loadHomeEditorInput().catch(() => {});
  }, []);

  return (
    <InputFallback
      loading
      isAgentConfigLoading={false}
      placeholder={t('dashboard.placeholder.chat')}
      value={value}
      onCompositionEnd={(event) => setBootDraft(event.currentTarget.value)}
      onCompositionStart={() => {}}
      onValueChange={setBootDraft}
    />
  );
});

HomeBootComposer.displayName = 'HomeBootComposer';

export default HomeBootComposer;
