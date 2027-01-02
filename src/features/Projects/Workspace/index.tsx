'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { lazy, memo, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router';

import { useProjectDefaultChannel } from '@/business/client/channel/useProjectDefaultChannel';
import AsyncError from '@/components/AsyncError';
import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import { useCurrentProjectDetail, useProjectByRef, useProjectStore } from '@/store/project';

import ProjectComposer, { type ProjectComposerRequest } from './ProjectComposer';

const ProjectOnboardingCard = lazy(() => import('../Onboarding/ProjectOnboardingCard'));

const styles = stylex.create({
  content: { overflow: 'auto', width: '100%', height: '100%' },
  heading: { textAlign: 'center' },
  intro: { width: '100%', maxWidth: '760px', marginInline: 'auto' },
  page: {
    boxSizing: 'border-box',
    width: {
      'default': 'min(1060px, calc(100% - 64px))',
      '@media (width <= 720px)': 'calc(100% - 40px)',
    },
    minHeight: '100%',
    marginInline: 'auto',
    paddingBlock: { 'default': '48px', '@media (width <= 720px)': '32px' },
  },
  shell: {
    overflow: 'hidden',
    height: '100%',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
});

/**
 * A project talks in its default channel, so opening it opens that channel. A project without one
 * its main agent answers in has this page instead: a composer that starts topics.
 */
const ProjectWorkspace = memo(() => {
  const { t } = useTranslation('project');
  const { projectId } = useParams<{ projectId: string }>();
  const detail = useCurrentProjectDetail(projectId);
  const { error, revalidate } = useProjectStore((s) => s.useFetchProjectDetail)(projectId);
  // The list row is enough to find the channel; the detail can come later.
  const project = useProjectByRef(projectId);
  const defaultChannel = useProjectDefaultChannel(
    project?.id ?? '',
    project?.coordinatorAgentId ?? '',
  );
  const [composerRequest, setComposerRequest] = useState<ProjectComposerRequest>();

  if (project && defaultChannel.channelId)
    return <Navigate replace relative={'path'} to={`channels/${defaultChannel.channelId}`} />;
  if (error && !detail)
    return <AsyncError error={error} variant={'page'} onRetry={() => revalidate()} />;
  if (!detail || defaultChannel.loading) return <RouteLoading />;

  return (
    <Flexbox className={stylex.props(styles.shell).className} flex={1}>
      <div {...stylex.props(styles.content)}>
        <Flexbox className={stylex.props(styles.page).className} gap={0} justify={'center'}>
          <Flexbox className={stylex.props(styles.intro).className} gap={18}>
            <Flexbox align={'center'} className={stylex.props(styles.heading).className} gap={5}>
              <Text fontSize={26} weight={650}>
                {t('overview.title')}
              </Text>
              <Text type={'secondary'}>{t('overview.description')}</Text>
            </Flexbox>
            <ProjectComposer detail={detail} key={detail.project.id} request={composerRequest} />
            <Suspense fallback={null}>
              <ProjectOnboardingCard
                detail={detail}
                key={detail.project.id}
                onComposerRequest={() => setComposerRequest({ at: Date.now() })}
              />
            </Suspense>
          </Flexbox>
          {/* The overview dashboard (./ProjectDashboard) is hidden until its replacement is designed */}
        </Flexbox>
      </div>
    </Flexbox>
  );
});

ProjectWorkspace.displayName = 'ProjectWorkspace';

export default ProjectWorkspace;
