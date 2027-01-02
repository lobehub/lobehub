import type { HighlighterProps, LobePrimaryColor, MermaidProps, NeutralColors } from '@lobehub/ui';

import type { ResponseAnimationStyle } from '../../aiProvider';

export type AnimationMode = 'disabled' | 'agile' | 'elegant';

export type InterfaceDensity = 'compact' | 'loose';

/**
 * What a message sent while the agent runs does: `queue` waits for the run to
 * end and sends one message per turn; `steer` joins the running turn at a
 * point the agent picks.
 */
export type FollowUpBehavior = 'queue' | 'steer';

/**
 * How the heterogeneous agent model selector looks: `simple` is the menu of
 * rows, `advanced` (labelled "Creative") the dial. The value names what the mode
 * is rather than how it looks, so a restyle keeps the stored preference.
 */
export type HeteroModelSelectorStyle = 'simple' | 'advanced';

/** The Follow-up behavior of a user who never picked one. */
export const DEFAULT_FOLLOW_UP_BEHAVIOR: FollowUpBehavior = 'steer';

/** The other Follow-up behavior: what Cmd/Ctrl+Enter sends with. */
export const oppositeFollowUpBehavior = (mode: FollowUpBehavior): FollowUpBehavior =>
  mode === 'queue' ? 'steer' : 'queue';

export interface UserGeneralConfig {
  animationMode?: AnimationMode;
  costEstimateWarningThreshold?: number;
  /**
   * Whether to auto-scroll during AI streaming output
   * @default true
   */
  enableAutoScrollOnStreaming?: boolean;
  /**
   * Whether to show the website/favicon icon before links in chat messages.
   * Turning it off renders plain links, which copy cleanly into email and other apps.
   * @default true
   */
  enableMessageLinkIcon?: boolean;
  /**
   * Whether Markdown pasted into the chat input is converted into rich text.
   * Off keeps the pasted text verbatim.
   * @default true
   */
  enablePasteAutoConvert?: boolean;
  /**
   * Whether to show the voice message button in the chat input bar.
   * @default false
   */
  enableVoiceMessage?: boolean;
  /**
   * Whether a turn's tool workflow starts expanded while the agent is still
   * running. Off keeps the running turn to a single live headline row.
   * @default false
   */
  expandWorkflowWhileStreaming?: boolean;
  /**
   * Messages sent while the agent runs.
   * @default 'steer'
   */
  followUpBehavior?: FollowUpBehavior;
  /**
   * Grayscale font antialiasing on macOS. Off falls back to the system default rendering.
   * @default true
   */
  fontAntialiasing?: boolean;
  fontSize: number;
  /**
   * Model selector of heterogeneous (CLI) agents in the chat input.
   * @default 'simple'
   */
  heteroModelSelectorStyle?: HeteroModelSelectorStyle;
  highlighterTheme?: HighlighterProps['theme'];
  interfaceDensity?: InterfaceDensity;
  isLiteMode: boolean;
  mermaidTheme?: MermaidProps['theme'];
  neutralColor?: NeutralColors;
  primaryColor?: LobePrimaryColor;
  /** A locale chosen by the user. An empty string records an explicit Automatic choice. */
  responseLanguage?: string;
  /**
   * With Follow-up behavior Steer: a message sent while an agent that can't
   * take messages mid-run is running stops that run and starts a new turn with
   * it, instead of waiting for the run to end.
   * @default false
   */
  restartUnsteerableRun?: boolean;
  /**
   * Whether a tool call that only reads an image (e.g. Claude Code `Read` of a
   * PNG) gets its own row with the image expanded. Off folds it into the
   * "N calls" collapse like any other call, collapsed until clicked.
   * @default true
   */
  showImageReadPreview?: boolean;
  /**
   * Whether each answer shows the model that produced it and its token usage.
   * Unset falls back to the retired `isDevMode` switch, so people who had
   * Advanced Tools on keep seeing it.
   * @default false
   */
  showMessageUsage?: boolean;
  telemetry: boolean;
  timezone?: string;
  transitionMode?: ResponseAnimationStyle;
}
