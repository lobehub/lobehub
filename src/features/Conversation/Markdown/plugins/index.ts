import Credential from './Credential';
import CustomEmoji from './CustomEmoji';
import FileLink from './FileLink';
import GoalTurn from './GoalTurn';
import ImageSearchRef from './ImageSearchRef';
import Link from './Link';
import LobeA2ui from './LobeA2ui';
import LobeAgents from './LobeAgents';
import LobeArtifact from './LobeArtifact';
import LobeThinking from './LobeThinking';
import LocalFile from './LocalFile';
import LocalFileLink from './LocalFileLink';
import McpEvent from './McpEvent';
import Mention from './Mention';
import ReferDocument from './ReferDocument';
import ReferTopic from './ReferTopic';
import ScmEvent from './ScmEvent';
import Skill from './Skill';
import Task from './Task';
import Thinking from './Thinking';
import Tool from './Tool';
import { type MarkdownElement } from './type';
import UserFeedback from './UserFeedback';
import { videoTimestampPlugin } from './VideoTimestamp';
import WebhookEvent from './WebhookEvent';

export type { MarkdownElement } from './type';

export const markdownElements: MarkdownElement[] = [
  Thinking,
  LobeArtifact,
  LobeA2ui,
  LobeThinking,
  LocalFile,
  Mention,
  ReferTopic,
  ReferDocument,
  Skill,
  Tool,
  Credential,
  Task,
  ScmEvent,
  McpEvent,
  WebhookEvent,
  GoalTurn,
  UserFeedback,
  videoTimestampPlugin,
  ImageSearchRef,
  LobeAgents,
  LocalFileLink,
  FileLink,
  CustomEmoji,
  Link,
];
