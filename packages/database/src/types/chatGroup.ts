import type { GroupFlow, GroupRunLimits } from '@lobechat/types';

export interface ChatGroupConfig {
  allowDM?: boolean;
  flow?: GroupFlow | null;
  forkedFromIdentifier?: string;
  limits?: GroupRunLimits | null;
  openingMessage?: string;
  openingQuestions?: string[];
  personal?: boolean;
  revealDM?: boolean;
  systemPrompt?: string;
}
