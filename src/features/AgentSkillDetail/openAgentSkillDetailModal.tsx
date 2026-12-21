'use client';

import { createModal } from '@lobehub/ui';
import { t } from 'i18next';
import { lazy, Suspense } from 'react';

const AgentSkillDetail = lazy(() => import('./index'));

/** A library skill's read-only detail (manifest, files, content) in a modal. */
export const openAgentSkillDetailModal = (skillId: string) =>
  createModal({
    content: (
      <Suspense fallback={<div style={{ height: '100%' }} />}>
        <AgentSkillDetail skillId={skillId} />
      </Suspense>
    ),
    footer: null,
    styles: { content: { height: 'calc(100dvh - 200px)', overflow: 'hidden', padding: 0 } },
    title: t('dev.title.skillDetails', { ns: 'plugin' }),
    width: 960,
  });
