export type TTSServer = 'openai';

export interface LobeAgentTTSConfig {
  showAllLocaleVoice?: boolean;
  ttsService: TTSServer;
  voice: {
    /** The voice it has on a call; unset, clients assign one to it. */
    live?: string;
    openai: string;
  };
}
