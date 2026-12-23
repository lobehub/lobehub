'use client';

import { createStaticStyles, cssVar, Flexbox, Text } from '@lobehub/ui';
import { lazy, memo, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useParams } from 'react-router';

import { useProjectDefaultChannel } from '@/business/client/channel/useProjectDefaultChannel';
import AsyncError from '@/components/AsyncError';
import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import ProjectDisabled from '@/features/Projects/ProjectDisabled';
import { useCurrentProjectDetail, useProjectByRef, useProjectStore } from '@/store/project';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

import ProjectComposer, { type ProjectComposerRequest } from './ProjectComposer';

const ProjectOnboardingCard = lazy(() => import('../Onboarding/ProjectOnboardingCard'));

const styles = createStaticStyles(({ css }) => ({
  content: css`
    overflow: auto;
    width: 100%;
    height: 100%;
  `,
  heading: css`
    text-align: center;
  `,
  intro: css`
    width: 100%;
    max-width: 760px;
    margin-inline: auto;
  `,
  page: css`
    box-sizing: border-box;
    width: min(1060px, calc(100% - 64px));
    min-height: 100%;
    margin-inline: auto;
    padding-block: 48px;

    @media (width <= 720px) {
      width: calc(100% - 40px);
      padding-block: 32px;
    }
  `,
  shell: css`
    overflow: hidden;
    height: 100%;
    background: ${cssVar.colorBgContainer};
  `,
}));

/**
 * A project talks in its default channel, so opening it opens that channel. A project without one
 * its main agent answers in has this page instead: a composer that starts topics.
 */
const ProjectWorkspace = memo(() => {
  const { t } = useTranslation('project');
  const { projectId } = useParams<{ projectId: string }>();
  const enabled = useUserStore(labPreferSelectors.enableProjects);
  const detail = useCurrentProjectDetail(projectId);
  const { error, revalidate } = useProjectStore((s) => s.useFetchProjectDetail)(projectId);
  // The list row is enough to find the channel; the detail can come later.
  const project = useProjectByRef(projectId);
  const defaultChannel = useProjectDefaultChannel(
    project?.id ?? '',
    project?.coordinatorAgentId ?? '',
  );
  const [composerRequest, setComposerRequest] = useState<ProjectComposerRequest>();

  if (!enabled) return <ProjectDisabled />;
  if (project && defaultChannel.channelId)
    return <Navigate replace relative={'path'} to={`channels/${defaultChannel.channelId}`} />;
  if (error && !detail)
    return <AsyncError error={error} variant={'page'} onRetry={() => revalidate()} />;
  if (!detail || defaultChannel.loading) return <RouteLoading />;

  return (
    <Flexbox className={styles.shell} flex={1}>
      <div className={styles.content}>
        <Flexbox className={styles.page} gap={0} justify={'center'}>
          <Flexbox className={styles.intro} gap={18}>
            <Flexbox align={'center'} className={styles.heading} gap={5}>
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
