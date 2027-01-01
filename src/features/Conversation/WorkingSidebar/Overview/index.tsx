'use client';

import { isDesktop } from '@lobechat/const';
import type { DeviceGitLinkedPullRequest } from '@lobechat/types';
import { Button, Center, Empty, Flexbox, toast } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import * as stylex from '@stylexjs/stylex';
import {
  BoxesIcon,
  FilesIcon,
  FileTextIcon,
  LaptopIcon,
  LibraryBigIcon,
  LinkIcon,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import ThreadListSection from '@/features/AgentSidebar/Topic/TopicListContent/ThreadList/ThreadListSection';
import { TopicBackgroundActivity } from '@/features/BackgroundActivity/TopicSection';
import { getAllWorkSummaries } from '@/features/Conversation/store/slices/data/workSummaries';
import type { TopicPullRequestView } from '@/features/TopicPullRequests/pullRequestView';
import WorkSummaryCard from '@/features/Work/WorkSummaryCard';
import { useLocalMachineDeviceIds } from '@/hooks/useLocalMachineDeviceIds';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { dbMessageSelectors, topicSelectors } from '@/store/chat/selectors';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useDensity } from '@/styles/density';
import { sidebarRow } from '@/styles/density.stylex';

import type { SidebarTabDescriptor } from '../dynamicTabs';
import GoalSection from '../GoalSection';
import ProgressSection from '../ProgressSection';
import { toLinkedPullRequest } from '../PullRequest/useSidebarPullRequests';
import { FinishedBackgroundTasks, RunningBackgroundTasks } from './BackgroundTasks';
import DeviceStatusSection from './DeviceStatusSection';
import KeptWorktreeRows, { RemovedWorktreeRow, useTopicWorktrees } from './KeptWorktreeRows';
import { openLinkPullRequestModal } from './LinkPullRequestModal';
import { withoutListedPullRequests } from './overviewData';
import { OverviewGroup, OverviewGroups, Reveal } from './OverviewGroup';
import OverviewHeader from './OverviewHeader';
import { ChevronRight, OverviewRow } from './OverviewRow';
import PortSwitcher from './PortSwitcher';
import PullRequestRow from './PullRequestRow';
import PullRequestRowMenu from './PullRequestRowMenu';
import { SimulatorRow } from './SimulatorRow';
import { TerminalRow } from './TerminalRow';
import { useWorkspaceGit } from './useWorkspaceGit';
import { ChangesRow, GitRows } from './WorkspaceGitRows';

const styles = stylex.create({
  body: {
    overflowY: 'auto',
    // The Overview floats as a bordered card, not a pane under the tab bar: the
    // pane's 4px top / 12px bottom left the first row hugging the top border while
    // the last 36px row added its own inset below. Equal block padding balances them.
    paddingBlock: sidebarRow.paneBlockEnd,
    paddingInline: sidebarRow.paneInline,
  },
});

interface OverviewProps {
  active: boolean;
  agentId?: string;
  /** Business tabs open from the start, listed with the resources. */
  defaultBusinessTabs?: SidebarTabDescriptor[];
  /** Routes file / git RPCs; empty for "This device", which reads over IPC. */
  deviceId?: string;
  environmentAvailable: boolean;
  /** Remove one of {@link pullRequests} from the topic. */
  onDismissPullRequest?: (pullRequest: TopicPullRequestView) => Promise<void>;
  /** Link a PR by URL; resolves to its `owner/repo#n`. */
  onLinkPullRequest?: (url: string) => Promise<string | undefined>;
  /** Open one of {@link pullRequests}. */
  onOpenPullRequest?: (pullRequest: TopicPullRequestView) => void;
  onOpenTab: (tab: string) => void;
  onRefreshPullRequest: () => Promise<unknown>;
  /** Parent-owned so the Overview row and the on-demand PR tab cannot disagree. */
  pullRequest?: DeviceGitLinkedPullRequest | null;
  /**
   * Every PR the topic's Work rows link, listed
   * under Outputs in place of the single branch PR.
   */
  pullRequests?: TopicPullRequestView[];
  repoType?: string;
  sourcePath?: string;
  /** The bound machine whose live status to show, local desktop included. */
  statusDeviceId?: string;
  workingDirectory?: string;
}

const pathBasename = (path: string) => path.replaceAll('\\', '/').split('/').findLast(Boolean);

/**
 * The topic at a glance, as five groups in the order a person asks: what is running now, what
 * came out of it, which tasks ended, where it runs, and where to go next. A group shows only
 * while it has content, and what arrives late eases in (see {@link OverviewGroup}).
 */
const Overview = memo<OverviewProps>(
  ({
    active,
    agentId,
    defaultBusinessTabs,
    deviceId,
    environmentAvailable,
    onDismissPullRequest,
    onLinkPullRequest,
    onOpenPullRequest,
    onOpenTab,
    onRefreshPullRequest,
    pullRequest,
    pullRequests,
    repoType,
    sourcePath,
    statusDeviceId,
    workingDirectory,
  }) => {
    const { t } = useTranslation('chat');
    const { tokens } = useDensity();
    const isHetero = useAgentStore(agentSelectors.isCurrentAgentHeterogeneous);
    const agentLibraryEnabled = useServerConfigStore(
      serverConfigSelectors.enableAgentKnowledgeSpace,
    );
    const localDeviceIds = useLocalMachineDeviceIds();
    const isThisDevice = isDesktop && (!deviceId || localDeviceIds.includes(deviceId));
    const otherDeviceId = isThisDevice ? undefined : deviceId;
    const topicId = useChatStore((s) => s.activeTopicId);
    const topicStatus = useChatStore((s) => topicSelectors.currentActiveTopic(s)?.status);
    const topicMetadata = useChatStore((s) => topicSelectors.currentActiveTopic(s)?.metadata);
    const threadId = useChatStore((s) => s.activeThreadId);
    const works = useChatStore((s) =>
      getAllWorkSummaries(dbMessageSelectors.activeDbMessages(s), threadId),
    );

    const topicWorktrees = useTopicWorktrees({
      metadata: topicMetadata,
      status: topicStatus,
      topicId: topicId ?? undefined,
      workingDirectory,
    });
    const worktreeRemoved = !!topicWorktrees.removed;
    const git = useWorkspaceGit({
      active,
      deviceId,
      onRefreshPullRequest,
      repoType,
      workingDirectory,
      worktreeRemoved,
    });

    // A PR the topic lists with its CI state is not repeated as an output card.
    const outputs = withoutListedPullRequests(works, pullRequests).slice(0, 3);
    const hasWorkspace = environmentAvailable && !!workingDirectory;
    const showEmptyWorkspace = environmentAvailable && !workingDirectory;
    const canLinkPullRequest = !!onLinkPullRequest && (!!repoType || !!pullRequests?.length);
    const showGit = hasWorkspace && !!repoType && !worktreeRemoved;

    const dismissPullRequest = (view: TopicPullRequestView) =>
      onDismissPullRequest?.(view).then(
        () => toast.info(t('workingPanel.overview.pr.dismissed', { name: `#${view.number}` })),
        () => toast.error(t('workingPanel.overview.pr.dismissFailed', { name: `#${view.number}` })),
      );

    return (
      <Flexbox className={stylex.props(styles.body).className}>
        {!environmentAvailable && !topicId && works.length === 0 && (
          <Center paddingBlock={tokens.space3xl}>
            <Empty
              description={t('workingPanel.overview.empty')}
              icon={BoxesIcon}
              title={t('workingPanel.overview.emptyTitle')}
            />
          </Center>
        )}

        <OverviewGroups>
          <OverviewGroup testId={'overview-group-now'}>
            <Reveal spacing={'section'}>
              <GoalSection />
            </Reveal>
            <Reveal spacing={'section'}>
              <ProgressSection />
            </Reveal>
            <Reveal spacing={'section'}>
              {/* Claude Code background tasks; async subagents stay in the thread list below. */}
              <RunningBackgroundTasks deviceId={deviceId} outputReadable={environmentAvailable} />
            </Reveal>
            <Reveal spacing={'section'}>
              {topicId && <ThreadListSection topicId={topicId} />}
            </Reveal>
            <Reveal spacing={'section'}>
              <TopicBackgroundActivity topicId={topicId} />
            </Reveal>
          </OverviewGroup>

          <OverviewGroup
            testId={'overview-group-outputs'}
            title={t('workingPanel.overview.outputs')}
            actions={
              <>
                {canLinkPullRequest && (
                  <Button
                    icon={LinkIcon}
                    size={'small'}
                    title={t('workingPanel.overview.pr.link')}
                    variant={'ghost'}
                    onClick={() => openLinkPullRequestModal(onLinkPullRequest!)}
                  >
                    {t('workingPanel.overview.pr.linkAction')}
                  </Button>
                )}
                {works.length > 0 && (
                  <Button size={'small'} variant={'ghost'} onClick={() => onOpenTab('works')}>
                    {t('workingPanel.overview.viewAll')}
                  </Button>
                )}
              </>
            }
          >
            {/* A topic's PRs are server records: they stay listed with their last known
                state even when the working directory cannot be read. */}
            {pullRequests?.map((view) => (
              <Reveal key={view.identifier}>
                <PullRequestRow
                  pullRequest={toLinkedPullRequest(view)}
                  tooltip={`${view.repoFullName}#${view.number} ${view.title}`}
                  unvouched={!view.vouched}
                  actions={
                    <PullRequestRowMenu
                      topicId={topicId}
                      view={view}
                      onDismiss={onDismissPullRequest && (() => void dismissPullRequest(view))}
                    />
                  }
                  onClick={() => onOpenPullRequest?.(view)}
                />
              </Reveal>
            ))}
            <Reveal>
              {!pullRequests && pullRequest && showGit && (
                <PullRequestRow pullRequest={pullRequest} onClick={() => onOpenTab('pr')} />
              )}
            </Reveal>
            <Reveal>
              {showGit && <ChangesRow git={git} onOpen={() => onOpenTab('review')} />}
            </Reveal>
            {outputs.map((work) => (
              <Reveal key={work.id}>
                <WorkSummaryCard item={work} variant={'inline'} />
              </Reveal>
            ))}
          </OverviewGroup>

          <OverviewGroup testId={'overview-group-finished'}>
            <Reveal spacing={'section'}>
              <FinishedBackgroundTasks deviceId={deviceId} outputReadable={environmentAvailable} />
            </Reveal>
          </OverviewGroup>

          <OverviewGroup
            testId={'overview-group-environment'}
            title={t('workingPanel.overview.group.environment')}
          >
            <Reveal>
              {hasWorkspace && (
                <OverviewHeader
                  deviceId={otherDeviceId}
                  error={!!git.error}
                  name={pathBasename(workingDirectory!)!}
                  path={workingDirectory!}
                  repoType={repoType}
                  onClick={() => onOpenTab('files')}
                />
              )}
            </Reveal>
            <Reveal>
              {showEmptyWorkspace && (
                <Center paddingBlock={tokens.space3xl}>
                  <Empty
                    description={t('workingPanel.overview.workspace.emptyDesc')}
                    icon={LaptopIcon}
                    title={t('workingPanel.overview.workspace.empty')}
                  />
                </Center>
              )}
            </Reveal>
            <Reveal>
              {/* A worktree the archive cleanup kept for its uncommitted work. */}
              {hasWorkspace && (
                <KeptWorktreeRows
                  entries={topicWorktrees.entries}
                  topicId={topicId ?? undefined}
                  onChange={topicWorktrees.mutate}
                />
              )}
            </Reveal>
            <Reveal>
              {hasWorkspace && topicWorktrees.removed && (
                <RemovedWorktreeRow entry={topicWorktrees.removed} />
              )}
            </Reveal>
            <Reveal>
              {showGit && (
                <GitRows
                  agentId={agentId}
                  deviceId={deviceId}
                  git={git}
                  isGithub={repoType === 'github'}
                  sourcePath={sourcePath}
                  workingDirectory={workingDirectory}
                />
              )}
            </Reveal>
            <Reveal>
              {/* The bound machine's live state, as its device card shows it. */}
              {statusDeviceId && <DeviceStatusSection active={active} deviceId={statusDeviceId} />}
            </Reveal>
            <Reveal>
              {/* A dev server runs in plain folders too, and without a folder at all. */}
              {otherDeviceId && (
                <PortSwitcher
                  active={active}
                  deviceId={otherDeviceId}
                  topicId={topicId ?? undefined}
                  workingDirectory={workingDirectory}
                />
              )}
            </Reveal>
          </OverviewGroup>

          <OverviewGroup testId={'overview-group-resources'} title={t('workingPanel.resources')}>
            <Reveal>
              {hasWorkspace && (
                <OverviewRow
                  icon={FilesIcon}
                  trailing={<ChevronRight />}
                  value={t('workingPanel.overview.files')}
                  onClick={() => onOpenTab('files')}
                />
              )}
              <OverviewRow
                icon={SkillsIcon}
                trailing={<ChevronRight />}
                value={t('workingPanel.resources.filter.skills')}
                onClick={() => onOpenTab('skills')}
              />
              {!isHetero && (
                <OverviewRow
                  icon={agentLibraryEnabled ? LibraryBigIcon : FileTextIcon}
                  trailing={<ChevronRight />}
                  value={t(
                    agentLibraryEnabled
                      ? 'workingPanel.resources.filter.library'
                      : 'workingPanel.resources.filter.documents',
                  )}
                  onClick={() => onOpenTab('documents')}
                />
              )}
              {defaultBusinessTabs?.map(({ icon, key, label }) => (
                <OverviewRow
                  icon={icon}
                  key={key}
                  trailing={<ChevronRight />}
                  value={label}
                  onClick={() => onOpenTab(key)}
                />
              ))}
            </Reveal>
            <Reveal>
              {(otherDeviceId || isThisDevice) && hasWorkspace && (
                <SimulatorRow
                  active={active}
                  deviceId={otherDeviceId}
                  workingDirectory={workingDirectory!}
                />
              )}
            </Reveal>
            <Reveal>
              <TerminalRow />
            </Reveal>
          </OverviewGroup>
        </OverviewGroups>
      </Flexbox>
    );
  },
);

Overview.displayName = 'WorkingSidebarOverview';

export default Overview;
