'use client';

import { createModal, Flexbox, Icon, Segmented, useModalContext } from '@lobehub/ui';
import { GithubIcon } from '@lobehub/ui/icons';
import { t } from 'i18next';
import { FileArchive, Link } from 'lucide-react';
import { Activity, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { usePermission } from '@/hooks/usePermission';

import { GithubImport } from './GithubImport';
import { SingleSkillImport, type SingleSkillImportSource } from './SingleSkillImport';
import { useGithubSkillImport } from './useGithubSkillImport';

export type { SingleSkillImportSource } from './SingleSkillImport';
export type SkillImportSource = 'github' | SingleSkillImportSource;

const SkillImportContent = () => {
  const { t } = useTranslation('setting');
  const { setCanDismissByClickOutside } = useModalContext();
  const [source, setSource] = useState<SkillImportSource>('github');
  const github = useGithubSkillImport();
  const [submitting, setSubmitting] = useState(false);
  const busy = submitting || github.loading;

  useEffect(() => {
    setCanDismissByClickOutside(!busy);
  }, [busy, setCanDismissByClickOutside]);

  return (
    <Flexbox gap={24}>
      <div aria-label={t('agentSkillModal.source')} role="group">
        <Segmented<SkillImportSource>
          block
          disabled={busy}
          value={source}
          options={[
            { icon: <Icon icon={GithubIcon} />, label: 'GitHub', value: 'github' },
            { icon: <Icon icon={Link} />, label: t('agentSkillModal.link'), value: 'url' },
            { icon: <Icon icon={FileArchive} />, label: t('agentSkillModal.file'), value: 'file' },
          ]}
          onChange={setSource}
        />
      </div>
      {source === 'github' && <GithubImport state={github} />}
      {/* lobe-design-ignore DETAIL-NO-EMPTY: fixed two-method pair ('url' / 'file') kept mounted via Activity, not a data collection */}
      {(['url', 'file'] as const).map((method) => (
        <Activity key={method} mode={source === method ? 'visible' : 'hidden'}>
          <SingleSkillImport
            canCreate={github.canCreate}
            loading={submitting}
            source={method}
            onLoadingChange={setSubmitting}
          />
        </Activity>
      ))}
    </Flexbox>
  );
};

const SingleSkillImportContent = ({ source }: { source: SingleSkillImportSource }) => {
  const { setCanDismissByClickOutside } = useModalContext();
  const { allowed: canCreate } = usePermission('create_content');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setCanDismissByClickOutside(!submitting);
  }, [submitting, setCanDismissByClickOutside]);

  return (
    <SingleSkillImport
      autoFocus
      canCreate={canCreate}
      loading={submitting}
      source={source}
      onLoadingChange={setSubmitting}
    />
  );
};

const SINGLE_IMPORT_TITLE_KEY = {
  file: 'market.skills.import.archive',
  url: 'market.skills.import.url',
} as const satisfies Record<SingleSkillImportSource, string>;

export const openSingleSkillImportModal = (source: SingleSkillImportSource) =>
  createModal({
    content: <SingleSkillImportContent source={source} />,
    title: t(SINGLE_IMPORT_TITLE_KEY[source], { ns: 'setting' }),
    width: 'min(480px, calc(100vw - 24px))',
  });

export const openSkillImportModal = () =>
  createModal({
    content: <SkillImportContent />,
    title: t('agentSkillModal.title', { ns: 'setting' }),
    width: 'min(560px, calc(100vw - 24px))',
  });
