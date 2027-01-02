import type { RouteObject } from 'react-router';

import { BusinessAgentPageRoutes } from '@/business/client/BusinessAgentPageRoutes';
import { agentDocumentRouteMeta } from '@/features/AgentDocumentPage/routeMeta';
import { goalDetailRouteMeta } from '@/features/AgentGoals/routeMeta';
import { taskRouteMeta } from '@/features/AgentTasks/routeMeta';
import {
  agentAutomationsRouteMeta,
  agentChannelDetailRouteMeta,
  agentChannelRouteMeta,
  agentCharacterRouteMeta,
  agentCredentialsRouteMeta,
  agentDeliveriesRouteMeta,
  agentDocumentsRouteMeta,
  agentEngineRouteMeta,
  agentEnvironmentRouteMeta,
  agentGoalsRouteMeta,
  agentGraphRouteMeta,
  agentInboxRouteMeta,
  agentInstructionRouteMeta,
  agentKnowledgeRouteMeta,
  agentMailRouteMeta,
  agentPermissionRouteMeta,
  agentPetRouteMeta,
  agentProfileRouteMeta,
  agentSelfLearningRouteMeta,
  agentSkillDetailRouteMeta,
  agentSkillsRouteMeta,
  agentStatisticsRouteMeta,
  agentTasksRouteMeta,
  agentToolsRouteMeta,
  agentWebhookRouteMeta,
  topicsRouteMeta,
} from '@/routes/(main)/agent/features/routeMeta';
import { agentDocumentListLoader } from '@/spa/router/agentDocumentListLoader';
import { AGENT_RESOURCE_PRELOAD_ID } from '@/spa/router/agentResourcePreload';
import { agentSkillPageLoader } from '@/spa/router/agentSkillPageLoader';
import { agentUsageLoader } from '@/spa/router/agentUsageLoader';
import { channelDataLoader } from '@/spa/router/channelDataLoader';
import { selfLearningLoader } from '@/spa/router/expertiseLoaders';
import { LegacyChannelRunTopicRedirect } from '@/spa/router/legacyPathRedirect';
import { LEGACY_REDIRECT_HANDLE } from '@/spa/router/marketplaceRoutes';
import { NoRouteSkeleton, routeMeta } from '@/spa/router/routeMeta';
import { taskDetailLoader } from '@/spa/router/taskDetailLoader';
import { TASK_DETAIL_PRELOAD_ID } from '@/spa/router/taskDetailPreload';
import { taskListLoader } from '@/spa/router/taskListLoader';
import { dynamicElement, dynamicLayout, redirectElement } from '@/utils/router';

// One element for both routes: a document and a skill share the same mounted
// layout, so moving between them keeps the sidebar instead of remounting it.
const agentResourceLayoutElement = dynamicLayout(
  () => import('@/routes/(main)/agent/docs/_layout'),
  'Desktop > Chat > DocumentLayout',
  { preloadId: AGENT_RESOURCE_PRELOAD_ID },
);

/**
 * The full-page agent surfaces under `/agent/:aid` beside the chat: docs,
 * goals, profile, instruction, knowledge, engine, environment, tools, skills, credentials, channels, topics, deliveries, statistics, self-evolving,
 * permission and tasks. Mounted by the desktop router under the agent layout
 * and reused by the mobile router (`mobileAgentRoutes.tsx`).
 */
export const agentPageChildren: RouteObject[] = [
  ...BusinessAgentPageRoutes,
  {
    children: [
      {
        element: dynamicElement(
          () => import('@/routes/(main)/agent/docs'),
          'Desktop > Chat > DocumentsIndex',
        ),
        handle: { meta: agentDocumentsRouteMeta },
        index: true,
      },
      {
        element: dynamicElement(
          () => import('@/routes/(main)/agent/docs/[docId]'),
          'Desktop > Chat > Document',
        ),
        handle: { meta: agentDocumentRouteMeta },
        path: ':docId',
      },
    ],
    element: agentResourceLayoutElement,
    // Seed the persisted document list before the docs sidebar paints.
    loader: agentDocumentListLoader,
    path: 'docs',
  },
  {
    element: dynamicElement(() => import('@/routes/(main)/agent/goals'), 'Desktop > Chat > Goals'),
    handle: { meta: agentGoalsRouteMeta },
    path: 'goals',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/goal/[goalId]'),
      'Desktop > Chat > Goal Detail',
    ),
    handle: { meta: goalDetailRouteMeta },
    path: 'goal/:goalId',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/profile'),
      'Desktop > Chat > Profile',
    ),
    handle: { meta: agentProfileRouteMeta },
    path: 'profile',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/instruction'),
      'Desktop > Chat > Instruction',
    ),
    handle: { meta: agentInstructionRouteMeta },
    path: 'instruction',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/knowledge'),
      'Desktop > Chat > Knowledge',
    ),
    handle: { meta: agentKnowledgeRouteMeta },
    path: 'knowledge',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/knowledge/documents'),
      'Desktop > Chat > Document Rules',
    ),
    handle: { meta: agentKnowledgeRouteMeta },
    // The page lists the same documents as the docs sidebar.
    loader: agentDocumentListLoader,
    path: 'knowledge/documents',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/engine'),
      'Desktop > Chat > Engine',
    ),
    handle: { meta: agentEngineRouteMeta },
    path: 'engine',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/environment'),
      'Desktop > Chat > Environment',
    ),
    handle: { meta: agentEnvironmentRouteMeta },
    path: 'environment',
  },
  {
    element: dynamicElement(() => import('@/routes/(main)/agent/tools'), 'Desktop > Chat > Tools'),
    handle: { meta: agentToolsRouteMeta },
    path: 'tools',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/skills'),
      'Desktop > Chat > Skills',
    ),
    handle: { meta: agentSkillsRouteMeta },
    path: 'skills',
  },
  // One of the agent's own skills. It shares the document view's layout, whose
  // sidebar switches between the agent's Documents and Skills.
  {
    children: [
      {
        element: dynamicElement(
          () => import('@/routes/(main)/agent/skills/[skillId]'),
          'Desktop > Chat > Skill Detail',
          { preloadId: AGENT_RESOURCE_PRELOAD_ID },
        ),
        handle: { meta: agentSkillDetailRouteMeta },
        index: true,
      },
    ],
    element: agentResourceLayoutElement,
    // Seed the persisted lists and the skill itself before the page paints.
    loader: agentSkillPageLoader,
    path: 'skills/:skillId',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/credentials'),
      'Desktop > Chat > Credentials',
    ),
    handle: { meta: agentCredentialsRouteMeta },
    path: 'credentials',
  },
  {
    element: dynamicElement(() => import('@/routes/(main)/agent/inbox'), 'Desktop > Chat > Inbox'),
    handle: { meta: agentInboxRouteMeta },
    path: 'inbox',
  },
  {
    element: dynamicElement(() => import('@/routes/(main)/agent/mail'), 'Desktop > Chat > Mail'),
    handle: { meta: agentMailRouteMeta },
    path: 'mail/:messageId?',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/channel'),
      'Desktop > Chat > Channel',
    ),
    handle: { meta: agentChannelRouteMeta },
    loader: channelDataLoader,
    path: 'channel',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/channel/[platform]'),
      'Desktop > Chat > Channel Platform',
    ),
    handle: { meta: agentChannelDetailRouteMeta },
    loader: channelDataLoader,
    path: 'channel/:platform',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/automations'),
      'Desktop > Chat > Automations',
    ),
    handle: { meta: agentAutomationsRouteMeta },
    path: 'automations',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/webhook'),
      'Desktop > Chat > Webhook',
    ),
    handle: { meta: agentWebhookRouteMeta },
    path: 'webhook',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/topics'),
      'Desktop > Chat > Topics',
    ),
    handle: { meta: topicsRouteMeta },
    path: 'topics',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/deliveries'),
      'Desktop > Chat > Deliveries',
    ),
    handle: { meta: agentDeliveriesRouteMeta },
    path: 'deliveries',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/statistics'),
      'Desktop > Chat > Statistics',
    ),
    handle: { meta: agentStatisticsRouteMeta },
    loader: agentUsageLoader,
    path: 'statistics',
  },
  {
    element: <LegacyChannelRunTopicRedirect />,
    handle: LEGACY_REDIRECT_HANDLE,
    path: 'channel-topic/:topicId',
  },
  // Legacy `/agent/:aid/stats` URLs — kept for deep-links.
  {
    element: redirectElement('../statistics'),
    path: 'stats',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/self-learning'),
      'Desktop > Chat > Self Learning',
    ),
    handle: { meta: agentSelfLearningRouteMeta },
    loader: selfLearningLoader,
    path: 'self-evolving',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/self-learning/new'),
      'Desktop > Chat > Self Learning > Create',
    ),
    handle: { meta: agentSelfLearningRouteMeta },
    path: 'self-evolving/new',
  },
  // 单个方向的成长画像。做成路由而不是页内状态，深链才打得开。
  {
    children: [
      {
        element: dynamicElement(
          () => import('@/routes/(main)/agent/self-learning/[domainId]'),
          'Desktop > Chat > Self Learning > Domain',
        ),
        handle: { meta: agentSelfLearningRouteMeta },
        index: true,
      },
      // 一个方向的全部经验（不折叠的完整清单）和单条经验详情。
      {
        element: dynamicElement(
          () => import('@/routes/(main)/agent/self-learning/[domainId]/experience'),
          'Desktop > Chat > Self Learning > Domain > Experience',
        ),
        handle: { meta: agentSelfLearningRouteMeta },
        path: 'experience',
      },
      {
        element: dynamicElement(
          () => import('@/routes/(main)/agent/self-learning/[domainId]/experience/[lessonId]'),
          'Desktop > Chat > Self Learning > Domain > Lesson',
        ),
        handle: { meta: agentSelfLearningRouteMeta },
        path: 'experience/:lessonId',
      },
      // Legacy `/rules` deep-links — kept so old links keep opening.
      {
        element: redirectElement('../experience'),
        path: 'rules',
      },
      {
        element: dynamicElement(
          () => import('@/routes/(main)/agent/self-learning/[domainId]/rules/[lessonId]'),
          'Desktop > Chat > Self Learning > Domain > Legacy Rule',
        ),
        handle: { meta: routeMeta({ Skeleton: NoRouteSkeleton }) },
        path: 'rules/:lessonId',
      },
    ],
    loader: selfLearningLoader,
    path: 'self-evolving/:domainId',
  },
  // Legacy `/self-learning` deep-links keep their remaining path when redirected.
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/self-learning/legacy'),
      'Desktop > Chat > Legacy Self Learning Redirect',
    ),
    handle: { meta: routeMeta({ Skeleton: NoRouteSkeleton }) },
    path: 'self-learning/*',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/character'),
      'Desktop > Chat > Character Card',
    ),
    handle: { meta: agentCharacterRouteMeta },
    path: 'character',
  },
  {
    element: dynamicElement(() => import('@/routes/(main)/agent/pet'), 'Desktop > Chat > LobePet'),
    handle: { meta: agentPetRouteMeta },
    path: 'pet',
  },
  // The speaking style and the opening used to be pages of their own; both now sit below the
  // character card.
  {
    element: redirectElement('../character'),
    handle: LEGACY_REDIRECT_HANDLE,
    path: 'speaking',
  },
  {
    element: redirectElement('../character'),
    handle: LEGACY_REDIRECT_HANDLE,
    path: 'opening',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/graph'),
      'Desktop > Chat > Graph Runtime',
    ),
    handle: { meta: agentGraphRouteMeta },
    path: 'graph',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/permission'),
      'Desktop > Chat > Permission',
    ),
    handle: { meta: agentPermissionRouteMeta },
    path: 'permission',
  },
  {
    element: dynamicElement(() => import('@/routes/(main)/agent/tasks'), 'Desktop > Chat > Tasks'),
    handle: { meta: agentTasksRouteMeta },
    loader: taskListLoader,
    path: 'tasks',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/agent/task/[taskId]'),
      'Desktop > Chat > Task Detail',
      { preloadId: TASK_DETAIL_PRELOAD_ID },
    ),
    handle: { meta: taskRouteMeta },
    loader: taskDetailLoader,
    // `:slug?` is the readable title tail (Linear-style). It is never
    // resolved against — `:taskId` alone identifies the task — so the
    // optional segment keeps every pre-slug link working.
    path: 'task/:taskId/:slug?',
  },
];
