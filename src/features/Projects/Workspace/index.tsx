'use client';

import { CHANNEL_URL } from '@lobechat/const';
import { createStaticStyles, cssVar, Flexbox, Text } from '@lobehub/ui';
import { lazy, memo, Suspense, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import ProjectChannelComposer from '@/business/client/channel/ProjectChannelComposer';
import { useProjectDefaultChannel } from '@/business/client/channel/useProjectDefaultChannel';
import AsyncError from '@/components/AsyncError';
import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import ProjectDisabled from '@/features/Projects/ProjectDisabled';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { type ProjectDetail, useCurrentProjectDetail, useProjectStore } from '@/store/project';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

import ProjectComposer from './ProjectComposer';

const ProjectOnboardingCard = lazy(() => import('../Onboarding/ProjectOnboardingCard'));

const styles = createStaticStyles(({ css }) => ({
  /** Holds the composer's place while the project's channel is looked up. */
  composerPending: css`
    min-height: 56px;
  `,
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
 * A project talks in its default channel, so its home writes there. A project without one its main
 * agent answers in starts a topic instead.
 */
const HomeComposer = ({ detail }: { detail: ProjectDetail }) => {
  const { t } = useTranslation('project');
  const navigate = useWorkspaceAwareNavigate();
  const { project } = detail;
  const { channelId, loading } = useProjectDefaultChannel(project.id, project.coordinatorAgentId);

  if (loading) return <div className={styles.composerPending} />;
  if (!channelId) return <ProjectComposer detail={detail} />;
  return (
    <ProjectChannelComposer
      channelId={channelId}
      key={channelId}
      placeholder={t('overview.composerPlaceholder')}
      onSent={() => navigate(CHANNEL_URL(channelId, null, project.slug ?? project.id))}
    />
  );
};

const ProjectWorkspace = memo(() => {
  const { t } = useTranslation('project');
  const { projectId } = useParams<{ projectId: string }>();
  const enabled = useUserStore(labPreferSelectors.enableProjects);
  const detail = useCurrentProjectDetail(projectId);
  const { error, revalidate } = useProjectStore((s) => s.useFetchProjectDetail)(projectId);
  const composerRef = useRef<HTMLDivElement>(null);
  /** The onboarding card's first chat: bring the composer into view, ready to type. */
  const focusComposer = () => {
    composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    composerRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
  };

  if (!enabled) return <ProjectDisabled />;
  if (error && !detail)
    return <AsyncError error={error} variant={'page'} onRetry={() => revalidate()} />;
  if (!detail) return <RouteLoading />;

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
            <div ref={composerRef}>
              <HomeComposer detail={detail} key={detail.project.id} />
            </div>
            <Suspense fallback={null}>
              <ProjectOnboardingCard
                detail={detail}
                key={detail.project.id}
                onComposerRequest={focusComposer}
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
