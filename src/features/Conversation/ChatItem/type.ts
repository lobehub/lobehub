import type { AlertProps, AvatarProps, DivProps, FlexboxProps } from '@lobehub/ui';
import type { EditableMessageProps, MetaData } from '@lobehub/ui/chat';
import type { ReactNode } from 'react';

/**
 * `MetaData` from `@lobehub/ui/chat` predates the agent's `name`/`title` split, so
 * it only carries `title`. Every caller in this app passes an agent meta that also
 * has `name` (see `useAgentMeta`), which is what the author label resolves from.
 */
export type ChatItemAvatarMeta = MetaData & { name?: string | null };

export interface ChatItemProps extends Omit<FlexboxProps, 'children' | 'onChange'> {
  aboveMessage?: ReactNode;
  actionAddon?: ReactNode;
  actions?: ReactNode;
  actionsWrapWidth?: number;
  afterActions?: ReactNode;
  /**
   * Set on agent messages: the avatar becomes an agent avatar, drawing the
   * agent's generated character when it has no avatar of its own. The id seeds
   * that character; an empty id falls back to the conversation's agent.
   */
  agentId?: string | null;
  avatar: ChatItemAvatarMeta;
  avatarProps?: AvatarProps;
  belowMessage?: ReactNode;
  children?: ReactNode;
  customAvatarRender?: (avatar: ChatItemAvatarMeta, node: ReactNode) => ReactNode;
  customErrorRender?: (error: AlertProps) => ReactNode;
  /**
   * @description Whether the chat item is disabled
   * @default false
   */
  disabled?: boolean;
  /**
   * @description Whether the chat item is in editing mode
   */
  editing?: boolean;
  /**
   * @description Props for Error render
   */
  error?: AlertProps;
  fontSize?: number;
  /** Rendered in the header row next to the time, independent of `showTitle`. */
  headerAddon?: ReactNode;
  /** A line of its own between the header row and the message body, such as the message being replied to. */
  headerLine?: ReactNode;
  /**
   * @description Whether the chat item is in loading state
   */
  loading?: boolean;
  /**
   * @description The message content of the chat item
   */
  message?: ReactNode;
  messageExtra?: ReactNode;
  /**
   * Marker rendered beside the bubble, on the side facing the conversation
   * (left of a user bubble), aligned with the message's first line. Used to
   * label how the message was delivered, such as a steered instruction.
   */
  messageLeading?: ReactNode;
  /**
   * Avatar click handler
   */
  onAvatarClick?: () => void;
  onDoubleClick?: DivProps['onDoubleClick'];
  /**
   * @default "..."
   */
  placeholderMessage?: string;
  /**
   * @description The placement of the chat item
   * @default 'left'
   */
  placement?: 'left' | 'right';
  /**
   * Quiet header: name and time sit on one baseline, one colour step lighter than the message,
   * like an IM author line. Off for the main chat, whose header stays as is.
   */
  quietHeader?: boolean;
  /**
   * @description Whether to hide the avatar
   * @default false
   */
  showAvatar?: boolean;
  /** Omit the identity row for a continuation in a grouped message feed. */
  showHeader?: boolean;
  /**
   * @description Whether to show the title of the chat item
   */
  showTitle?: boolean;
  text?: EditableMessageProps['text'];
  /**
   * @description The timestamp of the chat item
   */
  time?: number;
  titleAddon?: ReactNode;
}
